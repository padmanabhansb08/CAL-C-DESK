"""Customer accounts against a stand-in Supabase: sign-up, sign-in, Google, and above all that one account can never
read or change another's tournament. Runs on per-account SQLite files, and on Postgres too when DATABASE_URL is set."""
import http.client
import hashlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent.parent
RUN = uuid.uuid4().hex[:8]
USERS = {f'{name}-{RUN}@example.com': {'id': str(uuid.uuid4()), 'password': 'correct-horse-battery', 'confirmed': name != 'new'}
         for name in ('asha', 'ben', 'new')}
ASHA, BEN, NEW = USERS


class Supabase(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def user(self, email):
        u = USERS[email]
        return {'id': u['id'], 'email': email, 'email_confirmed_at': '2026-01-01' if u['confirmed'] else None}

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))) or b'{}')
        url = urlparse(self.path)
        grant = parse_qs(url.query).get('grant_type', [''])[0]
        if grant == 'pkce':
            ok = body.get('auth_code') == 'good-code' and body.get('code_verifier')
            return self.reply(200, {'user': self.user(BEN)}) if ok else self.reply(400, {'msg': 'bad code'})
        if grant == 'password':
            u = USERS.get(body.get('email'))
            if not u or u['password'] != body.get('password'):
                return self.reply(400, {'error_description': 'Invalid login credentials'})
            return self.reply(200, {'user': self.user(body['email'])})
        return self.reply(200, {})


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Client:
    def __init__(self, port):
        self.port, self.cookies = port, {}

    def page(self, path):
        with urllib.request.urlopen(f'http://127.0.0.1:{self.port}{path}', timeout=10) as r:
            return r.status

    def call(self, path, body=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=30)
        sent = {'Content-Type': 'application/json', 'Cookie': '; '.join(f'{k}={v}' for k, v in self.cookies.items()), **(headers or {})}
        conn.request('POST' if body is not None else 'GET', path, None if body is None else json.dumps(body), sent)
        r = conn.getresponse()
        data = r.read()
        for name, value in r.getheaders():
            if name.lower() == 'set-cookie':
                key, _, rest = value.partition('=')
                self.cookies[key] = rest.split(';')[0]
        location = r.getheader('Location')
        if location:
            conn.close()
            return r.status, {'location': location}
        conn.close()
        try:
            return r.status, json.loads(data or b'{}')
        except ValueError:
            return r.status, {'location': location}


def run(database_url):
    fake = ThreadingHTTPServer(('127.0.0.1', 0), Supabase)
    threading.Thread(target=fake.serve_forever, daemon=True).start()
    port = free_port()
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, 'DB_PATH': str(Path(tmp) / 'main.sqlite3'), 'PORT': str(port), 'BACKUP_HOURS': '0',
               'FFK_RELAUNCHED': '1', 'PYTHONUTF8': '1', 'DATABASE_URL': database_url,
               'SUPABASE_URL': f'http://127.0.0.1:{fake.server_port}', 'SUPABASE_ANON_KEY': 'anon',
               # Asha stands in for the owner of the FFK design.
               'FFK_OWNER_SHA256': hashlib.sha256(ASHA.encode()).hexdigest()}
        proc = subprocess.Popen([sys.executable, str(ROOT / 'server.py')], cwd=ROOT, env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            asha, ben, stranger = Client(port), Client(port), Client(port)
            for _ in range(100):
                try:
                    if stranger.call('/health')[0] == 200:
                        break
                except OSError:
                    time.sleep(0.2)
            else:
                raise AssertionError('server did not start')

            status, session = stranger.call('/api/session')
            assert session['accounts'] and not session['authenticated'], session
            assert session['brand'] == 'general', 'the sign-in screen is the general design'
            assert stranger.call('/api/state')[0] == 401
            assert stranger.call('/api/login', {'password': 'a-long-password'})[0] == 404, 'the single-password door is closed'
            assert stranger.call('/api/account/signup', {'email': NEW, 'password': 'short'})[0] == 400
            assert stranger.call('/api/account/signup', {'email': NEW, 'password': 'correct-horse-battery'})[0] == 200
            status, refused = stranger.call('/api/account/signin', {'email': NEW, 'password': 'correct-horse-battery'})
            assert status == 400 and 'Confirm your email' in refused['error'], refused
            assert stranger.call('/api/account/signin', {'email': ASHA, 'password': 'wrong-password'})[0] == 400

            assert asha.call('/api/account/signin', {'email': ASHA, 'password': 'correct-horse-battery'})[0] == 200
            assert ben.call('/api/account/signin', {'email': BEN, 'password': 'correct-horse-battery'})[0] == 200
            assert asha.call('/api/session')[1]['email'] == ASHA
            assert asha.call('/api/session')[1]['brand'] == 'ffk'
            assert ben.call('/api/session')[1]['brand'] == 'general'
            assert asha.call('/api/state')[1] == {'teams': [], 'matches': []}, 'a new account starts empty'

            team = {'id': 'team-asha', 'name': 'ASHA SQUAD', 'players': [{'id': f'p{i}', 'name': f'P{i}'} for i in range(4)]}
            status, saved = asha.call('/api/state', {'teams': [team], 'matches': []})
            assert status == 200, saved
            assert asha.call('/api/state')[1]['teams'][0]['name'] == 'ASHA SQUAD'
            assert ben.call('/api/state')[1]['teams'] == [], 'another account sees nothing of it'
            assert ben.call('/api/backup')[1]['state']['teams'] == []

            asha_key = asha.call('/api/host/access', {})[1]['key']
            ben_key = ben.call('/api/host/access', {})[1]['key']
            screen = Client(port)
            assert screen.call('/api/host/state', headers={'X-Host-Key': asha_key})[1]['brand'] == 'ffk', 'host screens match their owner'
            assert screen.call('/api/wheel', headers={'X-Host-Key': ben_key})[1]['brand'] == 'general'
            assert screen.call('/api/host/state', headers={'X-Host-Key': asha_key})[1]['teams'][0]['name'] == 'ASHA SQUAD'
            assert screen.call('/api/host/state', headers={'X-Host-Key': ben_key})[1]['teams'] == []
            forged = asha_key.split('.')[0] + '.' + ben_key.split('.')[1]
            assert screen.call('/api/host/state', headers={'X-Host-Key': forged})[0] == 401, 'a key opens only its own workspace'
            assert screen.call('/api/host/state', headers={'X-Host-Key': '../../x.y'})[0] == 401
            assert screen.call('/api/state', headers={'X-Host-Key': asha_key})[0] == 401, 'a host link cannot open the desk'

            listed = '\n'.join('P%d, Q%d, R%d, S%d' % (i, i, i, i) for i in range(2))
            assert ben.call('/api/slots', {'text': listed})[1]['teams'][0]['name'] == 'P0', 'no FFK prefix outside the FFK account'
            google = Client(port)
            status, start = google.call('/auth/google')
            assert status == 302 and 'code_challenge=' in start['location'] and google.cookies['ffk_pkce'], start
            status, done = google.call('/auth/callback?code=good-code')
            assert status == 302 and done['location'] == '/', done
            assert google.call('/api/session')[1]['email'] == BEN
            assert Client(port).call('/auth/callback?code=good-code')[1]['location'].startswith('/#auth_error=')

            # Profile, plan and usage: signed-in only, per account, and nothing is charged.
            for path, body in (('/api/account', None), ('/api/account/profile', {'name': 'X'}), ('/api/account/subscribe', {'plan': 'pro', 'interval': 'month'}),
                               ('/api/account/billing-portal', {}), ('/api/account/signout-all', {})):
                assert Client(port).call(path, body)[0] == 401, path
            status, info = ben.call('/api/account')
            assert status == 200 and info['email'] == BEN and info['subscription'] == {'plan': 'free', 'status': 'early_access', 'interval': None, 'currentPeriodEnd': None, 'cancelAtPeriodEnd': False}, info
            assert [p['id'] for p in info['plans']] == ['free', 'pro'] and info['plans'][1]['price'] == {'15d': 500, '30d': 700, 'year': 4000} and info['billingReady'] is False and info['interest'] is None
            assert info['usage']['matchesThisMonth'] == 0 and info['usage']['enforced'] is False
            assert asha.call('/api/account')[1]['subscription']['status'] == 'complimentary', 'the owner account is not billed'
            assert ben.call('/api/account/profile', {'name': '  Ben\x00  Cole\n'})[1]['name'] == 'Ben Cole', 'one clean line'
            assert ben.call('/api/account/profile', {'name': 5})[0] == 400
            assert ben.call('/api/account')[1]['name'] == 'Ben Cole' and asha.call('/api/account')[1]['name'] == '', 'names are per account'
            assert ben.call('/api/account/subscribe', {'plan': 'free', 'interval': 'month'})[0] == 400
            assert ben.call('/api/account/subscribe', {'plan': 'gold', 'interval': 'month'})[0] == 400
            assert ben.call('/api/account/subscribe', {'plan': 'pro', 'interval': 'month'})[0] == 400, 'only 15 days, 30 days or a year'
            assert ben.call('/api/account/subscribe', {'plan': 'pro', 'interval': '15d'})[0] == 200
            status, asked = ben.call('/api/account/subscribe', {'plan': 'pro', 'interval': 'year'})
            assert status == 200 and asked['interest'] is True and 'url' not in asked, asked
            after = ben.call('/api/account')[1]
            assert after['interest']['plan'] == 'pro' and after['interest']['interval'] == 'year' and after['subscription']['plan'] == 'free', 'asking is not buying'
            assert asha.call('/api/account')[1]['interest'] is None
            assert ben.call('/api/account/billing-portal', {})[0] == 503, 'no billing portal before payments exist'
            other = Client(port)
            assert other.call('/api/account/signin', {'email': BEN, 'password': 'correct-horse-battery'})[0] == 200
            assert other.call('/api/account/signout-all', {})[0] == 200
            assert other.call('/api/state')[0] == 401 and ben.call('/api/state')[0] == 401 and google.call('/api/state')[0] == 401, 'every device is signed out'
            assert asha.call('/api/state')[0] == 200, 'other accounts stay signed in'
            assert ben.call('/api/account/signin', {'email': BEN, 'password': 'correct-horse-battery'})[0] == 200
            assert Client(port).call('/api/account/delete', {'email': BEN})[0] == 401
            assert ben.call('/api/account/delete', {'email': ASHA})[0] == 400, 'the typed email must be their own'
            assert ben.call('/api/state')[1]['teams'], 'a refused delete erases nothing'
            kept = dict(ben.cookies)
            assert ben.call('/api/account/delete', {'email': BEN})[0] == 200
            ben.cookies = kept
            assert ben.call('/api/state')[0] == 401, 'every sign-in ends'
            assert screen.call('/api/host/state', headers={'X-Host-Key': ben_key})[0] == 401, 'and the host link'
            assert asha.call('/api/state')[1]['teams'], 'other accounts are untouched'
            for legal in ('/privacy.html', '/terms.html'):
                assert stranger.page(legal) == 200, legal

            old = dict(asha.cookies)
            assert asha.call('/api/logout', {})[0] == 200
            asha.cookies = old
            assert asha.call('/api/state')[0] == 401, 'a signed-out cookie stops working'
        finally:
            proc.terminate()
            try:
                proc.wait(10)
            except subprocess.TimeoutExpired:
                proc.kill()
            fake.shutdown()


def unreachable():
    """A wrong DATABASE_URL answers clearly and never repeats the password."""
    port = free_port()
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, 'DB_PATH': str(Path(tmp) / 'main.sqlite3'), 'PORT': str(port), 'BACKUP_HOURS': '0',
               'FFK_RELAUNCHED': '1', 'PYTHONUTF8': '1', 'SUPABASE_URL': 'http://127.0.0.1:1', 'SUPABASE_ANON_KEY': 'anon',
               'DATABASE_URL': 'postgresql://someone:s3cretpass@127.0.0.1:1/postgres'}
        proc = subprocess.Popen([sys.executable, str(ROOT / 'server.py')], cwd=ROOT, env=env,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            client = Client(port)
            for _ in range(100):
                try:
                    status, health = client.call('/health')
                    break
                except OSError:
                    time.sleep(0.2)
            assert status == 200 and health['status'] == 'degraded', health
            assert 's3cretpass' not in json.dumps(health), health
            client.cookies['ffk'] = 'probe'
            assert client.call('/api/session')[0] == 503
        finally:
            proc.terminate()
            proc.wait(10)


def main():
    run('')
    unreachable()
    where = 'SQLite files'
    if os.environ.get('DATABASE_URL'):
        run(os.environ['DATABASE_URL'])
        where += ' and Postgres'
    print(f'PASS: email and Google sign-in, unconfirmed refused, accounts isolated (desk, backup, host link), sign-out; on {where}.')


if __name__ == '__main__':
    main()
