"""Optional SETUP_TOKEN: with it set on the host, only someone who knows it can create the first organizer password.
Without it, first-run setup is unchanged (checked by check-security-policy)."""
import http.client
import json
import os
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


def call(port, path, body=None):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
    conn.request('POST' if body is not None else 'GET', path, body=None if body is None else json.dumps(body),
                 headers={'Content-Type': 'application/json'})
    r = conn.getresponse()
    data = json.loads(r.read() or b'{}')
    conn.close()
    return r.status, data


def main():
    port = free_port()
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, 'DB_PATH': str(Path(tmp) / 'token.sqlite3'), 'PORT': str(port), 'BACKUP_HOURS': '0',
               'FFK_RELAUNCHED': '1', 'PYTHONUTF8': '1', 'SETUP_TOKEN': 'host-secret-123'}
        proc = subprocess.Popen([sys.executable, str(ROOT / 'server.py')], cwd=ROOT, env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try:
                    if call(port, '/health')[0] == 200:
                        break
                except OSError:
                    time.sleep(0.2)
            else:
                raise AssertionError('server did not start')
            status, session = call(port, '/api/session')
            assert session['setup'] and session['setupRequiresToken'], session
            password = 'organizer-password-1'
            assert call(port, '/api/login', {'password': password})[0] == 403, 'setup without the token is refused'
            assert call(port, '/api/login', {'password': password, 'setupToken': 'wrong'})[0] == 403, 'wrong token is refused'
            assert call(port, '/api/session')[1]['setup'], 'a refused setup creates no password'
            assert call(port, '/api/login', {'password': password, 'setupToken': 'host-secret-123'})[0] == 200
            status, session = call(port, '/api/session')
            assert not session['setup'] and not session['setupRequiresToken'], session
            assert call(port, '/api/login', {'password': password})[0] == 200, 'later sign-ins need only the password'
        finally:
            proc.terminate()
            try:
                proc.wait(10)
            except subprocess.TimeoutExpired:
                proc.kill()
    print('PASS: with SETUP_TOKEN set, first-run setup needs the token; later sign-ins need only the password.')


if __name__ == '__main__':
    main()
