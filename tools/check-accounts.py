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
         for name in ('asha', 'ben', 'new', 'cara')}
ASHA, BEN, NEW, CARA = USERS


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


ORDERS, PAYMENTS = {}, {}


REFUSE_KEYS = []  # non-empty: the stand-in refuses the keys, as Razorpay does for wrong or revoked ones


class Razorpay(BaseHTTPRequestHandler):
    """A stand-in for Razorpay's API: it makes orders, and says whether an order was paid and a payment captured."""

    def log_message(self, *args):
        pass

    def send(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        if REFUSE_KEYS:
            return self.send(401, {'error': {'description': 'Authentication failed'}})
        if self.headers.get('Authorization') == 'Basic ' + __import__('base64').b64encode(b'rzp_test_key:rzp_secret').decode():
            return True
        self.send(401, {'error': {'description': 'Authentication failed'}})

    def do_POST(self):
        if not self.allowed():
            return
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if self.path.endswith('/orders'):
            order_id = 'order_TEST%03d' % (len(ORDERS) + 1)
            ORDERS[order_id] = {'id': order_id, 'status': 'created', 'amount': body['amount'], 'amount_paid': 0, 'currency': body['currency'],
                                'notes': body['notes'], 'receipt': body['receipt']}
            return self.send(200, ORDERS[order_id])
        if self.path.endswith('/capture'):
            payment = PAYMENTS.get(self.path.split('/')[-2])
            if not payment or body['amount'] != ORDERS[payment['order_id']]['amount']:
                return self.send(400, {'error': {'description': 'Capture amount must equal the authorized amount'}})
            payment['status'] = 'captured'
            ORDERS[payment['order_id']].update(status='paid', amount_paid=body['amount'])
            return self.send(200, payment)
        self.send(404, {'error': {'description': 'Not found'}})

    def do_GET(self):
        if not self.allowed():
            return
        table = ORDERS if '/orders/' in self.path else PAYMENTS
        item = table.get(self.path.rsplit('/', 1)[-1])
        self.send(200, item) if item else self.send(400, {'error': {'description': 'The id provided does not exist'}})


def run(database_url):
    fake = ThreadingHTTPServer(('127.0.0.1', 0), Supabase)
    razorpay = ThreadingHTTPServer(('127.0.0.1', 0), Razorpay)
    threading.Thread(target=razorpay.serve_forever, daemon=True).start()
    ORDERS.clear()
    PAYMENTS.clear()
    threading.Thread(target=fake.serve_forever, daemon=True).start()
    port = free_port()
    with tempfile.TemporaryDirectory() as tmp:
        env = {**os.environ, 'DB_PATH': str(Path(tmp) / 'main.sqlite3'), 'PORT': str(port), 'BACKUP_HOURS': '0',
               'UPI_ID': 'warwdesk@testbank', 'UPI_NAME': 'War Desk Test',
               'RAZORPAY_KEY_ID': 'rzp_test_key', 'RAZORPAY_KEY_SECRET': 'rzp_secret', 'RAZORPAY_WEBHOOK_SECRET': 'whsec_test',
               'RAZORPAY_API': f'http://127.0.0.1:{razorpay.server_port}/v1',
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
            assert [p['id'] for p in info['plans']] == ['free', 'pro'] and info['plans'][1]['price'] == {'15d': 500, '30d': 700, 'year': 4745} and info['billingReady'] is True and info['interest'] is None
            assert info['usage']['matchesThisMonth'] == 0 and info['usage']['enforced'] is True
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
            # UPI payments: the customer says they paid, the owner sees the money and approves, the plan runs for the paid days.
            assert Client(port).call('/api/account/upi?plan=pro&interval=30d')[0] == 401
            status, pay = ben.call('/api/account/upi?plan=pro&interval=30d')
            assert status == 200 and pay['amount'] == 700 and pay['upiId'] == 'warwdesk@testbank' and 'am=700.00' in pay['link'] and pay['link'].startswith('upi://pay?pa=warwdesk%40testbank'), pay
            assert pay['qr'].startswith('<svg'), 'a QR picture comes with it'
            assert ben.call('/api/account/upi?plan=free&interval=30d')[0] == 400 and ben.call('/api/account/upi?plan=pro&interval=week')[0] == 400
            assert ben.call('/api/account')[1]['upi'] is True and ben.call('/api/account')[1]['admin'] is False and asha.call('/api/account')[1]['admin'] is True
            assert ben.call('/api/account/pay', {'plan': 'pro', 'interval': '30d', 'ref': '12'})[0] == 400, 'a real reference is needed'
            assert ben.call('/api/account/pay', {'plan': 'free', 'interval': '30d', 'ref': '426199837710'})[0] == 400
            assert Client(port).call('/api/account/pay', {'plan': 'pro', 'interval': '30d', 'ref': '426199837710'})[0] == 401
            status, sent = ben.call('/api/account/pay', {'plan': 'pro', 'interval': '30d', 'ref': ' 4261 9983 7710 '})
            assert status == 200 and sent['payment']['ref'] == '426199837710' and sent['payment']['status'] == 'pending' and sent['payment']['amount'] == 700, sent
            assert ben.call('/api/account/pay', {'plan': 'pro', 'interval': '30d', 'ref': '426199837710'})[0] == 400, 'the same reference twice'
            assert ben.call('/api/account')[1]['subscription']['plan'] == 'free', 'saying you paid is not paying'
            assert Client(port).call('/api/admin/payments')[0] == 401 and ben.call('/api/admin/payments')[0] == 403, 'only the owner sees payments'
            assert ben.call('/api/admin/payments/decide', {'owner': 'x', 'id': 'y', 'action': 'approve'})[0] == 403
            status, listing = asha.call('/api/admin/payments')
            assert status == 200 and len(listing['pending']) == 1 and listing['pending'][0]['email'] == BEN and listing['pending'][0]['duplicate'] is False, listing
            item = listing['pending'][0]
            decide = lambda action, **extra: asha.call('/api/admin/payments/decide', {'owner': item['owner'], 'id': item['id'], 'action': action, **extra})
            assert asha.call('/api/admin/payments/decide', {'owner': item['owner'], 'id': 'nope', 'action': 'approve'})[0] == 404
            assert asha.call('/api/admin/payments/decide', {'owner': 'not-an-id', 'id': item['id'], 'action': 'approve'})[0] == 400
            assert decide('maybe')[0] == 400
            assert decide('approve')[0] == 200
            sub = ben.call('/api/account')[1]['subscription']
            assert sub['plan'] == 'pro' and sub['status'] == 'active' and sub['interval'] == '30d' and abs(sub['currentPeriodEnd'] - (time.time() + 30 * 86400)) < 300, sub
            assert decide('approve')[0] == 409 and decide('reject')[0] == 409, 'a payment is decided once'
            assert ben.call('/api/account')[1]['payments'][-1]['status'] == 'approved'
            # Paying again before the end adds on to the days that are left.
            ben.call('/api/account/pay', {'plan': 'pro', 'interval': '15d', 'ref': 'AB12CD34EF56'})
            item = asha.call('/api/admin/payments')[1]['pending'][0]
            assert decide('approve')[0] == 200
            more = ben.call('/api/account')[1]['subscription']
            assert abs(more['currentPeriodEnd'] - (sub['currentPeriodEnd'] + 15 * 86400)) < 5, 'extended, not restarted'
            # A refused payment changes nothing.
            ben.call('/api/account/pay', {'plan': 'pro', 'interval': 'year', 'ref': 'ZZ99YY88XX77'})
            item = asha.call('/api/admin/payments')[1]['pending'][0]
            assert decide('reject')[0] == 200
            assert ben.call('/api/account')[1]['subscription']['currentPeriodEnd'] == more['currentPeriodEnd']
            assert [p['status'] for p in ben.call('/api/account')[1]['payments']] == ['approved', 'approved', 'rejected']
            recent = asha.call('/api/admin/payments')[1]
            assert not recent['pending'] and len(recent['recent']) == 3
            for n in range(3):
                assert ben.call('/api/account/pay', {'plan': 'pro', 'interval': '30d', 'ref': 'REF00000000%d' % n})[0] == 200
            assert ben.call('/api/account/pay', {'plan': 'pro', 'interval': '30d', 'ref': 'REF000000009'})[0] == 400, 'three waiting at most'
            for row in asha.call('/api/admin/payments')[1]['pending']:
                assert asha.call('/api/admin/payments/decide', {'owner': row['owner'], 'id': row['id'], 'action': 'reject'})[0] == 200
            # Razorpay Standard Checkout: our server makes an order, Razorpay's window takes the payment, and the plan switches on
            # only when Razorpay says the order was paid. The Key Secret never reaches the browser.
            import hmac as _hmac
            sign = lambda order, pay, secret='rzp_secret': _hmac.new(secret.encode(), f'{order}|{pay}'.encode(), hashlib.sha256).hexdigest()
            verify = lambda who, order, pay, signature=None: who.call('/api/billing/verify-payment', {'razorpay_order_id': order, 'razorpay_payment_id': pay, 'razorpay_signature': signature if signature is not None else sign(order, pay)})
            def webhook(event, secret='whsec_test'):
                body = json.dumps(event).encode()
                conn = http.client.HTTPConnection('127.0.0.1', port, timeout=30)
                conn.request('POST', '/api/billing/webhook', body, {'Content-Type': 'application/json', 'X-Razorpay-Signature': _hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()})
                return conn.getresponse().status
            def pay_order(order, amount=None, pay='pay_TESTPAID01'):
                ORDERS[order].update(status='paid', amount_paid=ORDERS[order]['amount'] if amount is None else amount)
                PAYMENTS[pay] = {'id': pay, 'order_id': order, 'status': 'captured'}
                return pay
            assert Client(port).call('/api/billing/create-order', {'plan': 'pro', 'interval': '30d'})[0] == 401
            assert ben.call('/api/billing/create-order', {'plan': 'free', 'interval': '30d'})[0] == 400
            assert ben.call('/api/billing/create-order', {'plan': 'pro', 'interval': 'week'})[0] == 400
            before = ben.call('/api/account')[1]['subscription']
            REFUSE_KEYS.append(True)
            status, refused = ben.call('/api/billing/create-order', {'plan': 'pro', 'interval': '30d'})
            REFUSE_KEYS.clear()
            assert status == 502 and 'payment keys were refused' in refused['error'], ('refused keys are not a sign-out', status, refused)
            status, started = ben.call('/api/billing/create-order', {'plan': 'pro', 'interval': '30d'})
            order = ORDERS['order_TEST001']
            assert status == 200 and started['orderId'] == 'order_TEST001' and started['amount'] == 70000 and started['currency'] == 'INR' and started['keyId'] == 'rzp_test_key', started
            assert 'rzp_secret' not in json.dumps(started), 'the Key Secret never reaches the browser'
            assert order['notes']['payment_id'] == order['receipt'] and order['amount'] == 70000, order
            assert all(p['status'] != 'created' for p in ben.call('/api/account')[1]['payments']), 'an unpaid attempt is not history'
            assert ben.call('/api/account')[1]['subscription'] == before, 'starting to pay is not paying'
            assert Client(port).call('/api/billing/verify-payment', {})[0] == 401
            assert ben.call('/api/billing/verify-payment', {'razorpay_order_id': 'order_TEST001'})[0] == 400, 'missing fields'
            assert verify(ben, 'order_TEST001', 'pay_TESTPAID01', signature='deadbeef')[0] == 400, 'a wrong signature unlocks nothing'
            assert verify(ben, 'order_TEST001', 'pay_TESTPAID01', signature=sign('order_TEST001', 'pay_TESTPAID01', secret='other'))[0] == 400
            assert verify(ben, 'order_TEST001', 'pay_TESTPAID01')[0] == 202, 'a right signature but Razorpay has not got the payment yet'
            assert ben.call('/api/account')[1]['subscription'] == before
            pay = pay_order('order_TEST001', amount=70000)
            assert verify(asha, 'order_TEST001', pay)[0] == 400, "another account cannot claim this order"
            status, done = verify(ben, 'order_TEST001', pay)
            assert status == 200 and done['status'] == 'paid', done
            paid = ben.call('/api/account')[1]
            assert paid['subscription']['plan'] == 'pro' and paid['subscription']['status'] == 'active' and abs(paid['subscription']['currentPeriodEnd'] - (before['currentPeriodEnd'] + 30 * 86400)) < 5, (before, paid['subscription'])
            assert paid['payments'][-1]['status'] == 'approved' and paid['payments'][-1]['via'] == 'razorpay' and paid['payments'][-1]['ref'] == pay
            end = paid['subscription']['currentPeriodEnd']
            assert verify(ben, 'order_TEST001', pay)[0] == 200 and ben.call('/api/account')[1]['subscription']['currentPeriodEnd'] == end, 'counted once'
            # A payment Razorpay has authorized but not captured is captured for the exact amount.
            ben.call('/api/billing/create-order', {'plan': 'pro', 'interval': '15d'})
            PAYMENTS['pay_TESTAUTH01'] = {'id': 'pay_TESTAUTH01', 'order_id': 'order_TEST002', 'status': 'authorized'}
            assert verify(ben, 'order_TEST002', 'pay_TESTAUTH01')[0] == 200 and PAYMENTS['pay_TESTAUTH01']['status'] == 'captured'
            assert abs(ben.call('/api/account')[1]['subscription']['currentPeriodEnd'] - (end + 15 * 86400)) < 5, 'paying again adds on'
            end += 15 * 86400
            # The amount Razorpay says was paid must match the plan; a short payment gives nothing.
            ben.call('/api/billing/create-order', {'plan': 'pro', 'interval': '15d'})
            short = pay_order('order_TEST003', amount=100, pay='pay_TESTSHORT1')
            assert verify(ben, 'order_TEST003', short)[0] == 400 and ben.call('/api/account')[1]['subscription']['currentPeriodEnd'] == end
            # The webhook finishes the job when the customer closes the page before the checkout reports back.
            ben.call('/api/billing/create-order', {'plan': 'pro', 'interval': '15d'})
            late = pay_order('order_TEST004', pay='pay_TESTLATE01')
            event = {'event': 'order.paid', 'payload': {'order': {'entity': {'id': 'order_TEST004'}}, 'payment': {'entity': {'id': late}}}}
            assert webhook(event, secret='wrong') == 400, 'a forged webhook is refused'
            assert ben.call('/api/account')[1]['subscription']['currentPeriodEnd'] == end
            assert webhook(event) == 200 and webhook(event) == 200
            assert abs(ben.call('/api/account')[1]['subscription']['currentPeriodEnd'] - (end + 15 * 86400)) < 5, 'the webhook paid it out once'
            assert webhook({'event': 'payment.failed', 'payload': {}}) == 200 and webhook({'event': 'order.paid', 'payload': {'order': {'entity': {'id': 'order_NOPE00'}}}}) == 200
            assert asha.call('/api/account')[1]['subscription']['status'] == 'complimentary'
            # The owner's account has its own prices, chosen by the server; nobody else sees or gets them, and they give the same Pro days.
            price = lambda who: next(p for p in who.call('/api/account')[1]['plans'] if p['id'] == 'pro')['price']
            assert price(asha) == {'15d': 10, '30d': 100, 'year': 1000} and price(ben) == {'15d': 500, '30d': 700, 'year': 4745}
            assert Client(port).call('/api/billing/create-order', {'plan': 'pro', 'interval': '30d'})[0] == 401
            sneaky = ben.call('/api/billing/create-order', {'plan': 'pro', 'interval': '30d', 'test': True, 'amount': 10, 'owner': True, 'admin': True})
            assert sneaky[0] == 200 and sneaky[1]['amount'] == 70000, 'a customer cannot ask for the owner price'
            assert asha.call('/api/account/upi?plan=pro&interval=30d')[1]['amount'] == 100 and ben.call('/api/account/upi?plan=pro&interval=30d')[1]['amount'] == 700
            for when, days, paise in (('15d', 15, 1000), ('30d', 30, 10000), ('year', 365, 100000)):
                status, started = asha.call('/api/billing/create-order', {'plan': 'pro', 'interval': when})
                oid = started['orderId']
                assert status == 200 and started['amount'] == paise and started['description'].startswith('Pro for'), started
                assert ORDERS[oid]['amount'] == paise
                if when == '15d':
                    assert asha.call('/api/account')[1]['subscription']['status'] == 'complimentary', 'only a finished payment changes the plan'
                    first_end = None
                pay = pay_order(oid, pay='pay_TESTOWNER%02d' % (days % 100))
                assert verify(asha, oid, pay)[0] == 200
                sub = asha.call('/api/account')[1]['subscription']
                assert sub['status'] == 'active' and sub['interval'] == when, sub
                expected = time.time() + days * 86400 if first_end is None else first_end + days * 86400
                assert abs(sub['currentPeriodEnd'] - expected) < 10, (when, sub)
                first_end = sub['currentPeriodEnd']
            assert [p['amount'] for p in asha.call('/api/account')[1]['payments']][-3:] == [10, 100, 1000]
            # Free plan: 2 matches a month, counted by the server whatever the browser says.
            cara = Client(port)
            assert cara.call('/api/account/signin', {'email': CARA, 'password': 'correct-horse-battery'})[0] == 200
            assert cara.call('/api/session')[1]['matchQuota']['limit'] == 2 and asha.call('/api/session')[1]['matchQuota']['limit'] is None
            squad = {'id': 't1', 'name': 'CARA SQUAD', 'players': [{'id': f'c{i}', 'name': f'C{i}'} for i in range(4)]}
            def match(mid, created='2020-01-01T00:00:00.000Z'):
                return {'id': mid, 'name': mid, 'map': 'Bermuda', 'created': created, 'rows': [{'placement': 1, 'teamId': 't1', 'teamName': 'CARA SQUAD', 'adjustments': [],
                        'players': [{'playerId': f'c{i}', 'name': f'C{i}', 'kills': 1} for i in range(4)]}]}
            def save(client, *ids, teams=(squad,)):
                return client.call('/api/state', {'teams': list(teams), 'matches': [match(i) for i in ids]})
            status, saved = save(cara, 'm1')
            assert status == 200 and saved['matchQuota']['used'] == 1, saved
            assert save(cara, 'm1', 'm2')[1]['matchQuota']['used'] == 2, 'an old date does not dodge the count'
            status, refused = save(cara, 'm1', 'm2', 'm3')
            assert status == 402 and refused['limit'] is True and 'choose Pro' in refused['error'], refused
            assert len(cara.call('/api/state')[1]['matches']) == 2, 'a refused save changes nothing'
            assert save(cara, 'm1', 'm2', teams=({**squad, 'name': 'CARA RENAMED'},))[0] == 200, 'teams stay editable at the limit'
            assert save(cara)[0] == 200 and save(cara, 'm3')[0] == 402, 'clearing the tournament does not reset the count'
            assert save(cara, 'm1', 'm2')[0] == 200, 'a match already counted can come back'
            assert cara.call('/api/matches/delete', {'id': 'm2'})[0] == 200
            assert cara.call('/api/session')[1]['matchQuota']['used'] == 1 and save(cara, 'm1', 'm3')[0] == 200, 'a quick undo is given back'
            backup = cara.call('/api/backup')[1]
            stamp = time.strftime('%Y-%m-%dT%H:%M:%S.000Z', time.gmtime())
            backup['state']['matches'] = [match(i, stamp) for i in ('b1', 'b2', 'b3')]
            assert cara.call('/api/state/restore', backup)[0] == 200, 'a backup is never refused'
            assert cara.call('/api/session')[1]['matchQuota']['used'] == 5 and save(cara, 'b1', 'b2', 'b3', 'b4')[0] == 402
            assert save(asha, *['p%d' % i for i in range(5)], teams=[*asha.call('/api/state')[1]['teams'], squad])[0] == 200, 'the owner is not limited'
            # Months, undo time and paid plans, without waiting for them.
            sys.path.insert(0, str(ROOT))
            from ffk_core import plans
            at = lambda text: __import__('datetime').datetime.fromisoformat(text).timestamp()
            dec, jan = at('2026-12-31T23:59:00+05:30'), at('2027-01-01T00:01:00+05:30')
            assert plans.month_of(dec) == '2026-12' and plans.month_of(jan) == '2027-01' and plans.next_month(dec) == '1 January'
            book, added = plans.add_matches(plans.ledger(None, {}, dec), {}, {'matches': [match('x')]}, dec)
            assert added == 1 and plans.ledger(book, {}, dec) == book and plans.ledger(book, {}, jan)['ids'] == {}, 'a new month starts at zero'
            assert plans.remove_match(book, 'x', dec + 599)['ids'] == {} and plans.remove_match(book, 'x', dec + 601) == book
            old = {'matches': [match('y', '2026-12-05T10:00:00.000Z'), match('z', '2026-11-05T10:00:00.000Z')]}
            assert list(plans.ledger(None, old, dec)['ids']) == ['y'], 'accounts from before the count start with this month only'
            assert plans.match_limit({'plan': 'pro'}) is None and plans.match_limit({'plan': 'free'}) == 2
            # A period that ran out is the Free plan again.
            sys.path.insert(0, str(ROOT))
            from ffk_core import plans
            ended = plans.subscription({'plan': 'pro', 'status': 'active', 'interval': '30d', 'currentPeriodEnd': 100}, now=200)
            assert ended['plan'] == 'free' and ended['status'] == 'expired' and ended['previousPlan'] == 'pro', ended
            assert plans.subscription({'plan': 'pro', 'status': 'active', 'interval': '30d', 'currentPeriodEnd': 300}, now=200)['plan'] == 'pro'
            assert Client(port).call('/api/account/delete', {'email': BEN})[0] == 401
            assert ben.call('/api/account/delete', {'email': ASHA})[0] == 400, 'the typed email must be their own'
            assert ben.call('/api/state')[1]['teams'], 'a refused delete erases nothing'
            kept = dict(ben.cookies)
            assert ben.call('/api/account/delete', {'email': BEN})[0] == 200
            ben.cookies = kept
            assert ben.call('/api/state')[0] == 401, 'every sign-in ends'
            assert screen.call('/api/host/state', headers={'X-Host-Key': ben_key})[0] == 401, 'and the host link'
            assert asha.call('/api/state')[1]['teams'], 'other accounts are untouched'
            for legal in ('/pricing.html', '/privacy.html', '/terms.html', '/refunds.html', '/contact.html'):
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
            razorpay.shutdown()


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
