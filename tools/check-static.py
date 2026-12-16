"""Check how the desk serves its own files: compressed scripts that match the originals, revalidation that answers
304, long caching only for images and fonts, and nothing outside public/ reachable."""
import gzip
import http.client
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def get(port, path, headers=None, method='GET'):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
    conn.request(method, path, headers=headers or {})
    r = conn.getresponse()
    body = r.read()
    out = (r.status, {k.lower(): v for k, v in r.getheaders()}, body)
    conn.close()
    return out


def main():
    port = free_port()
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, 'DB_PATH': str(Path(tmp) / 'check.sqlite3'), 'PORT': str(port), 'BACKUP_HOURS': '0',
               'FFK_RELAUNCHED': '1', 'PYTHONUTF8': '1'}
        proc = subprocess.Popen([sys.executable, str(ROOT / 'server.py')], cwd=ROOT, env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try:
                    if get(port, '/health')[0] == 200:
                        break
                except OSError:
                    time.sleep(0.2)
            else:
                raise AssertionError('server did not start')

            original = (ROOT / 'public' / 'workspace.js').read_bytes()
            status, headers, body = get(port, '/workspace.js', {'Accept-Encoding': 'gzip'})
            assert status == 200 and headers.get('content-encoding') == 'gzip', (status, headers)
            assert gzip.decompress(body) == original, 'compressed script differs from the file'
            assert len(body) < len(original) * 0.5, 'the script was not meaningfully compressed'
            assert headers.get('cache-control') == 'no-cache' and headers.get('vary') == 'Accept-Encoding', headers

            status, _, again = get(port, '/workspace.js', {'Accept-Encoding': 'gzip', 'If-None-Match': headers['etag']})
            assert status == 304 and not again, 'unchanged script should answer 304'

            status, headers, body = get(port, '/workspace.js')
            assert status == 200 and 'content-encoding' not in headers and body == original, 'plain clients get the file as is'

            status, headers, page = get(port, '/', {'Accept-Encoding': 'gzip'})
            assert status == 200 and headers.get('content-encoding') == 'gzip', 'the home page is compressed too'
            page = gzip.decompress(page).decode()
            links = re.findall(r'(?:src|href)="([\w.-]+\.(?:js|css)\?v=\w+)"', page)
            assert len(links) > 10 and headers.get('cache-control') == 'no-cache', 'the page itself is always revalidated'
            for link in links:
                cache = get(port, '/' + link)[1].get('cache-control', '')
                assert 'immutable' in cache, (link, cache)
            assert get(port, '/workspace.js?v=old')[1]['cache-control'] == 'no-cache', 'a stale link is never pinned'
            app = get(port, '/' + next(link for link in links if link.startswith('app.js')))[2].decode()
            lazy = re.search(r"'(killgraph\.js\?v=\w+)'", app).group(1)
            assert 'immutable' in get(port, '/' + lazy)[1]['cache-control'], 'tools loaded later are pinned too'

            status, headers, _ = get(port, '/assets/fonts/dm-sans-latin-400-normal.woff2', {'Accept-Encoding': 'gzip'})
            assert status == 200 and 'content-encoding' not in headers and 'max-age=604800' in headers.get('cache-control', ''), headers

            for path in ('/server.py', '/war.sqlite3', '/../server.py', '/nothing.js', '/ffk_core/policy.py'):
                assert get(port, path, {'Accept-Encoding': 'gzip'})[0] in (403, 404), path
            assert get(port, '/api/state')[0] == 401, 'API stays closed without a sign-in'
        finally:
            proc.terminate()
            try:
                proc.wait(10)
            except subprocess.TimeoutExpired:
                proc.kill()
    print('static serving ok: gzip, 304 revalidation, asset caching, nothing outside public/ exposed')


if __name__ == '__main__':
    main()
