"""FFK War Desk: one organizer, SQLite persistence, no API keys."""
import urllib.parse
import base64, gzip, hmac, json, os, secrets, socket, sqlite3, threading, time
from contextlib import contextmanager
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
import local_ocr
import default_rosters
from ffk_core import accounts, billing, brand, plans, policy, backup, logs, static_files, validate, weekly
from ffk_core.scan_gate import ScanGate, Busy, TimedOut, warm_reader

ROOT = Path(__file__).parent
def _load_env_file():
    """Local settings from a .env file next to this program (kept out of git). Real environment variables always win.
    The checks set FFK_NO_ENV_FILE so your own keys and sign-in settings never change what they test."""
    if os.environ.get('FFK_NO_ENV_FILE'):
        return
    try:
        lines = (ROOT / '.env').read_text(encoding='utf-8').splitlines()
    except OSError:
        return
    for line in lines:
        key, sep, value = line.strip().partition('=')
        key = key.strip()
        if sep and key and not key.startswith('#') and key not in os.environ:
            os.environ[key] = value.strip().strip('"\'')


_load_env_file()
DB = Path(os.environ.get('DB_PATH', ROOT / 'war.sqlite3'))
BACKUP_FORMAT = 'ffk-war-desk-backup'


def storage_persistent():
    """False when the database sits on a container's own disk, which a redeploy replaces (no volume mounted).
    STORAGE_PERSISTENT=1/0 overrides the check."""
    forced = os.environ.get('STORAGE_PERSISTENT')
    if forced in ('0', '1'):
        return forced == '1'
    in_container = Path('/.dockerenv').exists() or any(k.startswith(('RAILWAY_', 'RENDER', 'FLY_')) for k in os.environ)
    if os.name != 'posix' or not in_container:
        return True
    try:
        folder = DB.parent if DB.parent.exists() else DB.parent.parent
        return os.stat(folder).st_dev != os.stat('/').st_dev
    except OSError:
        return True
throttle = policy.Throttle()
limiter = policy.RateLimiter()
# Maps on the final-map wheel (same names as the match form); public/wheel.js holds their artwork.
WHEEL_MAPS = ['Bermuda', 'Purgatory', 'Kalahari', 'NexTerra', 'Solara', 'Alpine']
# The reader runs in its own process so a stuck read can be stopped for real (SCAN_ISOLATE=0 uses a thread).
def _reader_workers():
    try:
        from ocr_engine import tuning
        return tuning.WORKERS
    except Exception:
        return 1


scan_gate = ScanGate(float(os.environ.get('SCAN_WAIT_SECONDS', '25')), float(os.environ.get('SCAN_TIMEOUT_SECONDS', '120')),
                     isolate=os.environ.get('SCAN_ISOLATE', '1') != '0', workers=_reader_workers(), warm=warm_reader)
MAX_CONNECTIONS = int(os.environ.get('MAX_CONNECTIONS', '64'))
log = logs.setup()


def scanner():
    # Imported lazily: the OCR stack is heavy and optional.
    try:
        import ocr_engine
        return ocr_engine if ocr_engine.available() else None
    except Exception:
        return None

def reader_settings():
    """The reader's speed settings (see ocr_engine/tuning.py), for the start-up line."""
    try:
        from ocr_engine import tuning
        return f'{tuning.describe()} usable_cpus={tuning.usable_cpus()}'
    except Exception:
        return 'settings unavailable'


def describe_timing(report):
    """One log-friendly string: engine total, then every stage as name=milliseconds/calls."""
    if not report:
        return ''
    stages = ' '.join(f"{name}={info['ms']:.0f}ms/{info['calls']}" for name, info in sorted(report['stages'].items(), key=lambda kv: -kv[1]['ms']))
    return f"engine={report['total'] / 1000:.1f}s {stages}"


class WarDeskServer(ThreadingHTTPServer):
    # Windows SO_REUSEADDR can let an old and new process share the same port.
    allow_reuse_address = os.name != 'nt'
    request_queue_size = 64
    _slots = threading.BoundedSemaphore(MAX_CONNECTIONS)

    def process_request(self, request, client_address):
        # A flood of idle connections must not exhaust threads: refuse beyond the cap.
        if not self._slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        super().process_request(request, client_address)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._slots.release()

    def server_bind(self):
        if os.name == 'nt':
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

@contextmanager
def _open(setup):
    """One connection per use: committed (or rolled back) and always closed, so no file handle lingers."""
    DB.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DB, timeout=30)
    try:
        setup(db)
        yield db
        db.commit()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def _full_setup(db):
    db.execute('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.execute('CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires REAL NOT NULL)')
    default_rosters.initialize(db)
    db.commit()


# The account whose workspace this request reads and writes (accounts mode only).
account = threading.local()


def connect():
    owner = getattr(account, 'owner', None)
    if accounts.enabled():
        if not owner:
            raise RuntimeError('No account selected for this request.')
        return accounts.workspace(DB, owner)
    return _open(_full_setup)


# One payment is switched on once, even if the return page and the webhook arrive together.
settle_lock = threading.Lock()


# Designs already written to their workspace, so a page load does not read them back every time.
stored_designs = {}


def current_brand():
    """The design of the workspace this request reads."""
    if not accounts.enabled():
        return brand.without_accounts()
    return get('brand') or 'general'


def init_db():
    with _open(_full_setup) as db:
        # Write-ahead logging lets reads and the periodic backup run alongside saves.
        db.execute('PRAGMA journal_mode=WAL')


def quick():
    """Light connection for per-request session checks (no roster bootstrap)."""
    return _open(lambda db: db.execute('CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, expires REAL NOT NULL)'))


def session_valid(token):
    return session_expires(token) is not None


def session_expires(token):
    """When this sign-in ends (epoch seconds), or None if it is unknown or over."""
    if not token:
        return None
    try:
        with quick() as db:
            row = db.execute('SELECT expires FROM sessions WHERE token_hash=?', (policy.hash_token(token),)).fetchone()
        return row[0] if row and row[0] > time.time() else None
    except sqlite3.Error:
        return None


def session_renew(token, expires):
    """Move the end of a sign-in that is in use forward. True when it was renewed."""
    try:
        with quick() as db:
            return db.execute('UPDATE sessions SET expires=? WHERE token_hash=? AND expires>?',
                              (expires, policy.hash_token(token), time.time())).rowcount == 1
    except sqlite3.Error:
        return False


def session_create(token, expires):
    with quick() as db:
        db.execute('DELETE FROM sessions WHERE expires <= ?', (time.time(),))
        db.execute('INSERT OR REPLACE INTO sessions VALUES (?,?)', (policy.hash_token(token), expires))


def session_delete(token):
    with quick() as db:
        db.execute('DELETE FROM sessions WHERE token_hash=?', (policy.hash_token(token),))

def get(key):
    with connect() as db:
        row = db.execute('SELECT value FROM settings WHERE key=?', (key,)).fetchone()
        return row[0] if row else None

def database_id():
    """A random ID made when this database is first used. A server whose disk was replaced (a redeploy without a
    volume) gets a new one, so the desk can tell "this server lost its data" from "the organizer reset the war"."""
    put_if_absent('db_id', secrets.token_hex(12))
    return get('db_id')


def put(key, value):
    with connect() as db:
        db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', (key, value))


def put_if_absent(key, value):
    """Store a setting only if it does not exist yet; True when this call stored it (atomic)."""
    with connect() as db:
        return db.execute('INSERT OR IGNORE INTO settings VALUES (?,?)', (key, value)).rowcount == 1

class Handler(SimpleHTTPRequestHandler):
    timeout = 30  # a client that stalls mid-request is dropped instead of holding a thread

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / 'public'), **kwargs)

    def end_headers(self):
        # self.headers is missing when the request line itself was malformed.
        for name, value in policy.security_headers(getattr(self, 'headers', None) or {}, getattr(self, 'path', '')):
            self.send_header(name, value)
        cache = getattr(self, '_cache', None)
        if cache:
            self.send_header('Cache-Control', cache)
        renewed = getattr(self, '_renewed_cookie', None)
        if renewed:
            self.send_header('Set-Cookie', renewed)
            self._renewed_cookie = None
        super().end_headers()

    def log_message(self, fmt, *args):
        quiet = getattr(self, 'path', '').split('?')[0] in ('/health', '/healthz', '/api/health')
        who = self.caller() if getattr(self, 'headers', None) else self.client_address[0]
        (log.debug if quiet else log.info)('http %s %s', who, fmt % args)

    def reply(self, status, payload, cookie=None):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        if cookie: self.send_header('Set-Cookie', cookie)
        self.end_headers()
        self.wfile.write(body)

    def cookies(self):
        return dict(x.strip().split('=', 1) for x in self.headers.get('Cookie', '').split(';') if '=' in x)

    def public_url(self):
        fixed = os.environ.get('PUBLIC_URL') or os.environ.get('RENDER_EXTERNAL_URL')
        scheme = 'https' if policy.is_https(self.headers) else 'http'
        return (fixed or f"{scheme}://{self.headers.get('Host', 'localhost')}").rstrip('/')

    def redirect(self, location, *cookies):
        self.send_response(302)
        self.send_header('Location', location)
        self.send_header('Cache-Control', 'no-store')
        for cookie in cookies:
            self.send_header('Set-Cookie', cookie)
        self.end_headers()

    def signed_in_as(self, owner, email):
        """A new session for a verified account; returns its cookie."""
        token = secrets.token_urlsafe(32)
        accounts.session_create(DB, token, owner, email, time.time() + policy.SESSION_SECONDS)
        account.owner = owner
        put_if_absent('state', json.dumps({'teams': [], 'matches': []}))
        log.info('account signed in id=%s ip=%s', owner, self.caller())
        return policy.session_cookie(token, self.headers)

    def host_allowed(self):
        """The organizer, or anyone holding this workspace's host link."""
        key = self.headers.get('X-Host-Key', '')
        if self.authorized():
            return True
        if accounts.enabled():
            owner = key.split('.', 1)[0]
            if not accounts.OWNER.match(owner):
                return False
            account.owner = owner
        expected = get('host_access_key')
        return bool(expected and key and hmac.compare_digest(key.encode(), expected.encode()))

    def google(self):
        """Both legs of Google sign-in. The verifier cookie is Lax so it survives the trip back from Google."""
        path, _, query = self.path.partition('?')
        clear = 'ffk_pkce=; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=0'
        try:
            if path == '/auth/google':
                url, verifier = accounts.google_start(self.public_url() + '/auth/callback')
                secure = '; Secure' if policy.is_https(self.headers) else ''
                return self.redirect(url, f'ffk_pkce={verifier}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600{secure}')
            code = urllib.parse.parse_qs(query).get('code', [''])[0]
            verifier = self.cookies().get('ffk_pkce', '')
            if not code or not verifier:
                raise accounts.AuthError('Google sign-in was cancelled. Try again.')
            owner, email = accounts.google_finish(code, verifier)
            return self.redirect('/', self.signed_in_as(owner, email), clear)
        except accounts.AuthError as error:
            return self.redirect('/#auth_error=' + urllib.parse.quote(str(error)), clear)

    def account_post(self, data):
        action = self.path.rsplit('/', 1)[-1]
        ip = self.caller()
        wait = throttle.retry_after(ip)
        if wait:
            return self.reply(429, {'error': f'Too many attempts. Try again in {max(1, wait // 60)} minute(s).'})
        email, password = data.get('email', ''), data.get('password', '')
        if not isinstance(email, str) or not isinstance(password, str) or len(email) > 254 or len(password) > 200:
            return self.reply(400, {'error': 'Invalid request'})
        if action in ('signin', 'signup', 'reset') and '@' not in email:
            return self.reply(400, {'error': 'Enter your email address.'})
        if action in ('signup', 'new-password') and len(password) < 10:
            return self.reply(400, {'error': 'Use at least 10 characters.'})
        try:
            if action == 'signin':
                owner, address = accounts.sign_in(email.strip(), password)
                throttle.succeeded(ip)
                return self.reply(200, {'ok': True}, self.signed_in_as(owner, address))
            if action == 'signup':
                accounts.sign_up(email.strip(), password, self.public_url() + '/')
                return self.reply(200, {'ok': True, 'message': 'Check your email and open the link to confirm your account, then sign in.'})
            if action == 'reset':
                accounts.send_reset(email.strip(), self.public_url() + '/')
                return self.reply(200, {'ok': True, 'message': 'If that email has an account, a reset link is on its way.'})
            if action == 'new-password':
                token = data.get('token', '')
                if not isinstance(token, str) or not token:
                    return self.reply(400, {'error': 'Open the link from your email again.'})
                accounts.set_password(token, password)
                return self.reply(200, {'ok': True, 'message': 'Password changed. Sign in with your new password.'})
        except accounts.AuthError as error:
            if action == 'signin':
                throttle.failed(ip)
            # 400, not 401: a refused sign-in is not an expired session.
            return self.reply(400, {'error': str(error)})
        return self.reply(404, {'error': 'Not found'})

    def account_info(self):
        """Everything the Account page shows: profile, plan, plan list, usage."""
        if not self.authorized():
            return self.reply(401, {'error': 'Please sign in.'})
        profile = json.loads(get('profile') or '{}')
        subscription = self.subscription()
        state = json.loads(get('state') or '{"teams":[],"matches":[]}')
        interest = json.loads(get('plan_interest') or 'null')
        payments = [{k: p.get(k) for k in ('id', 'plan', 'interval', 'amount', 'ref', 'at', 'status', 'decidedAt', 'via', 'test')}
                    for p in json.loads(get('payments') or '[]') if p.get('status') != 'created'][-10:]
        return self.reply(200, {'email': self.email, 'name': profile.get('name', ''), 'subscription': subscription,
                                'plans': plans.catalog(), 'currency': plans.CURRENCY, 'usage': plans.usage(state, plans.ledger(json.loads(get('match_usage') or 'null'), state)),
                                'billingReady': billing.ready(), 'interest': interest, 'upi': billing.upi() is not None,
                                'payments': payments, 'admin': self.is_admin(), 'testAmount': plans.TEST_AMOUNT})

    def subscription(self):
        return plans.subscription(json.loads(get('subscription') or 'null'), brand.for_email(self.email) == 'ffk')

    def match_quota(self):
        """This month's matches against the plan's limit, so the desk can say so before a match is read."""
        limit = plans.match_limit(self.subscription())
        if limit is None:
            return {'used': 0, 'limit': None, 'resets': plans.next_month()}
        return plans.quota(plans.ledger(json.loads(get('match_usage') or 'null'), json.loads(get('state') or '{}')), limit)

    def is_admin(self):
        """The owner of this War Desk (the FFK design account) approves UPI payments."""
        return bool(self.email) and brand.for_email(self.email) == 'ffk'

    def upi_details(self):
        """What the payment screen shows: the amount, a UPI link for phones and a QR picture for computers."""
        if not self.authorized():
            return self.reply(401, {'error': 'Please sign in.'})
        details = billing.upi()
        if not details:
            return self.reply(503, {'error': 'UPI payments are not switched on yet.'})
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        plan, interval = (query.get('plan') or [''])[0], (query.get('interval') or [''])[0]
        if plan not in plans.BY_ID or plan == 'free' or interval not in plans.INTERVALS:
            return self.reply(400, {'error': 'Choose a plan and a billing period.'})
        amount = plans.amount(plan, interval)
        note = 'War Desk ' + plans.BY_ID[plan]['name']
        link = billing.upi_link(amount, note)
        return self.reply(200, {'amount': amount, 'upiId': details['id'], 'name': details['name'], 'link': link, 'qr': billing.upi_qr_svg(link)})

    def upi_pay(self, data):
        """The customer says they paid: saved as waiting, until the owner sees the money and approves it."""
        if not self.authorized():
            return self.reply(401, {'error': 'Please sign in.'})
        if not billing.upi():
            return self.reply(503, {'error': 'UPI payments are not switched on yet.'})
        plan, interval = data.get('plan'), data.get('interval')
        if plan not in plans.BY_ID or plan == 'free' or interval not in plans.INTERVALS:
            return self.reply(400, {'error': 'Choose a plan and a billing period.'})
        ref = plans.clean_ref(data.get('ref'))
        if not ref:
            return self.reply(400, {'error': 'Enter the UPI reference from your payment app (usually 12 digits).'})
        saved = json.loads(get('payments') or '[]')
        if any(p.get('ref') == ref for p in saved):
            return self.reply(400, {'error': 'You already sent this reference.'})
        if sum(1 for p in saved if p.get('status') == 'pending') >= 3:
            return self.reply(400, {'error': 'You already have 3 payments waiting for approval. They will be checked soon.'})
        entry = {'id': secrets.token_hex(6), 'plan': plan, 'interval': interval, 'amount': plans.amount(plan, interval), 'ref': ref,
                 'email': self.email, 'at': time.time(), 'status': 'pending'}
        put('payments', json.dumps((saved + [entry])[-50:]))
        log.info('upi payment submitted id=%s plan=%s interval=%s', account.owner, plan, interval)
        return self.reply(200, {'ok': True, 'payment': {k: entry[k] for k in ('id', 'plan', 'interval', 'amount', 'ref', 'at', 'status')},
                                'message': 'Thank you. We will check the payment and switch your plan on.'})

    def account_checkout(self, data):
        """Start a Razorpay payment: make an order for this plan and hand back what the checkout window needs."""
        if not self.authorized():
            return self.reply(401, {'error': 'Please sign in.'})
        if not billing.ready():
            return self.reply(503, {'error': 'Online payment is not switched on yet.'})
        plan, interval = data.get('plan'), data.get('interval')
        if plan not in plans.BY_ID or plan == 'free' or interval not in plans.INTERVALS:
            return self.reply(400, {'error': 'Choose a plan and a billing period.'})
        test = bool(data.get('test'))
        if test and not self.is_admin():
            return self.reply(403, {'error': 'Only the owner can make a test payment.'})
        amount, now, pid = (plans.TEST_AMOUNT if test else plans.amount(plan, interval)), time.time(), secrets.token_hex(6)
        if amount * 100 < 100:
            return self.reply(400, {'error': 'That amount is too small to charge.'})
        label = {'15d': '15 days', '30d': '30 days', 'year': '1 year'}[interval]
        try:
            order = billing.create_order(amount, pid, {'owner': account.owner, 'payment_id': pid})
        except billing.GatewayError as error:
            log.warning('razorpay order failed id=%s: %s', account.owner, error)
            return self.reply(502, {'error': str(error)})
        saved = [p for p in json.loads(get('payments') or '[]') if not (p.get('status') == 'created' and now - p.get('at', 0) > 86400)]
        saved.append({'id': pid, 'plan': plan, 'interval': interval, 'amount': amount, 'ref': None, 'email': self.email, 'at': now,
                      'status': 'created', 'provider': 'razorpay', 'orderId': order['id'], **({'test': True} if test else {})})
        put('payments', json.dumps(saved[-50:]))
        return self.reply(200, {'orderId': order['id'], 'amount': order.get('amount', int(round(amount * 100))), 'currency': 'INR',
                                'keyId': billing.public_key(), 'name': 'War Desk', 'description': ('Test: ' if test else '') + f"{plans.BY_ID[plan]['name']} for {label}", 'email': self.email})

    def settle_order(self, order_id, payment_id=None):
        """Ask Razorpay whether this order was paid, and if so switch the plan on, once. Returns 'paid', 'waiting' or 'unknown'.
        Razorpay's own answer decides: what a browser or a webhook says is only a reason to ask."""
        try:
            order = billing.fetch_order(order_id)
            if order.get('status') != 'paid' and payment_id:
                payment = billing.fetch_payment(payment_id)
                # Payments left "authorized" (not yet captured) are captured here, for the order's exact amount.
                if payment.get('order_id') == order_id and payment.get('status') == 'authorized':
                    billing.capture_payment(payment_id, order.get('amount', 0))
                    order = billing.fetch_order(order_id)
        except billing.GatewayError:
            return 'waiting'
        notes = order.get('notes') if isinstance(order.get('notes'), dict) else {}
        owner, pid = notes.get('owner'), notes.get('payment_id')
        if not (isinstance(owner, str) and accounts.OWNER.match(owner) and isinstance(pid, str)):
            return 'unknown'
        if order.get('status') != 'paid':
            return 'waiting'
        with settle_lock:
            mine = account.owner
            account.owner = owner
            try:
                saved = json.loads(get('payments') or '[]')
                entry = next((p for p in saved if p.get('id') == pid and p.get('orderId') == order_id), None)
                if not entry:
                    return 'unknown'
                if entry.get('status') == 'approved':
                    return 'paid'
                if int(order.get('amount_paid') or 0) != int(round(entry['amount'] * 100)):
                    log.warning('razorpay amount mismatch id=%s payment=%s', owner, pid)
                    return 'unknown'
                entry.update({'status': 'approved', 'decidedAt': time.time(), 'via': 'razorpay', 'ref': payment_id or entry.get('ref')})
                put('subscription', json.dumps(plans.grant(json.loads(get('subscription') or 'null'), entry['plan'], entry['interval'], time.time())))
                put('payments', json.dumps(saved))
            finally:
                account.owner = mine
        log.info('razorpay payment settled id=%s payment=%s', owner, pid)
        return 'paid'

    def billing_verify(self, data):
        """The checkout window finished: check Razorpay's signature, then confirm the order with Razorpay before paying out the plan."""
        if not self.authorized():
            return self.reply(401, {'error': 'Please sign in.'})
        order_id, payment_id, signature = data.get('razorpay_order_id'), data.get('razorpay_payment_id'), data.get('razorpay_signature')
        if not all(isinstance(v, str) and v for v in (order_id, payment_id, signature)):
            return self.reply(400, {'error': 'The payment details are incomplete.'})
        if not billing.verify_checkout_signature(order_id, payment_id, signature):
            log.warning('razorpay signature mismatch id=%s', account.owner)
            return self.reply(400, {'error': 'The payment could not be verified, so nothing was switched on.'})
        if not any(p.get('orderId') == order_id for p in json.loads(get('payments') or '[]')):
            return self.reply(400, {'error': 'That payment does not belong to this account.'})
        result = self.settle_order(order_id, payment_id)
        if result == 'paid':
            return self.reply(200, {'ok': True, 'status': 'paid'})
        if result == 'waiting':
            return self.reply(202, {'ok': True, 'status': 'waiting', 'message': 'Your payment is being confirmed. Your plan switches on as soon as it goes through.'})
        return self.reply(400, {'error': 'The payment could not be verified, so nothing was switched on.'})

    def billing_webhook(self):
        """Razorpay tells us about a paid order, even if the customer closed the page before it finished."""
        size, problem = policy.parse_content_length(self.headers.get('Content-Length'), self.path)
        if problem:
            return self.reply(413 if 'large' in problem else 400, {'error': problem})
        raw = self.rfile.read(size)
        if not billing.verify_webhook(raw, self.headers.get('X-Razorpay-Signature', '')):
            log.warning('razorpay webhook refused ip=%s', self.caller())
            return self.reply(400, {'error': 'Bad signature'})
        try:
            event = json.loads(raw)
            kind, body = event.get('event'), event['payload']
            if kind == 'order.paid':
                order_id, payment_id = body['order']['entity']['id'], body.get('payment', {}).get('entity', {}).get('id')
            elif kind == 'payment.captured':
                payment = body['payment']['entity']
                order_id, payment_id = payment['order_id'], payment['id']
            else:
                return self.reply(200, {'ok': True, 'ignored': True})
        except (ValueError, KeyError, TypeError, AttributeError):
            return self.reply(200, {'ok': True, 'ignored': True})
        self.settle_order(order_id, payment_id if isinstance(payment_id, str) else None)
        return self.reply(200, {'ok': True})

    def admin_payments(self):
        if not self.authorized():
            return self.reply(401, {'error': 'Please sign in.'})
        if not self.is_admin():
            return self.reply(403, {'error': 'Only the owner can see payments.'})
        rows = []
        for owner, value in accounts.owners_with(DB, 'payments'):
            try:
                rows += [{**p, 'owner': owner} for p in json.loads(value) if isinstance(p, dict)]
            except ValueError:
                continue
        counts = {}
        for row in rows:
            counts[row.get('ref')] = counts.get(row.get('ref'), 0) + 1
        for row in rows:
            row['duplicate'] = counts.get(row.get('ref'), 0) > 1
        pending = sorted((r for r in rows if r.get('status') == 'pending'), key=lambda r: r.get('at', 0))
        recent = sorted((r for r in rows if r.get('status') in ('approved', 'rejected')), key=lambda r: r.get('decidedAt') or r.get('at', 0), reverse=True)[:20]
        return self.reply(200, {'pending': pending, 'recent': recent})

    def admin_decide(self, data):
        if not self.authorized():
            return self.reply(401, {'error': 'Please sign in.'})
        if not self.is_admin():
            return self.reply(403, {'error': 'Only the owner can approve payments.'})
        owner, pid, action = data.get('owner'), data.get('id'), data.get('action')
        if not isinstance(owner, str) or not accounts.OWNER.match(owner) or not isinstance(pid, str) or action not in ('approve', 'reject'):
            return self.reply(400, {'error': 'Invalid request'})
        mine = account.owner
        account.owner = owner  # this request now reads and writes that customer's workspace
        try:
            saved = json.loads(get('payments') or '[]')
            entry = next((p for p in saved if p.get('id') == pid), None)
            if not entry:
                return self.reply(404, {'error': 'That payment was not found.'})
            if entry.get('status') != 'pending':
                return self.reply(409, {'error': 'That payment was already ' + str(entry.get('status')) + '.'})
            entry['status'] = 'approved' if action == 'approve' else 'rejected'
            entry['decidedAt'] = time.time()
            if action == 'approve':
                put('subscription', json.dumps(plans.grant(json.loads(get('subscription') or 'null'), entry['plan'], entry['interval'], time.time())))
            put('payments', json.dumps(saved))
        finally:
            account.owner = mine
        log.info('upi payment %s id=%s payment=%s', entry['status'], owner, pid)
        return self.reply(200, {'ok': True, 'status': entry['status']})

    def account_settings(self, data):
        """Signed-in account actions: display name, choosing a plan, billing portal, signing out everywhere."""
        if not self.authorized():
            return self.reply(401, {'error': 'Please sign in.'})
        action = self.path.rsplit('/', 1)[-1]
        if action == 'profile':
            name = plans.clean_name(data.get('name', ''))
            if name is None:
                return self.reply(400, {'error': 'Invalid request'})
            put('profile', json.dumps({'name': name}))
            return self.reply(200, {'ok': True, 'name': name})
        if action == 'subscribe':
            plan, interval = data.get('plan'), data.get('interval')
            if plan not in plans.BY_ID or plan == 'free' or interval not in plans.INTERVALS:
                return self.reply(400, {'error': 'Choose a plan and a billing period.'})
            # No payment taken here: remember who wants what, so nobody is charged and nobody is lost.

            put('plan_interest', json.dumps({'plan': plan, 'interval': interval, 'at': time.time()}))
            return self.reply(200, {'interest': True, 'message': 'Saved. Nothing is charged: you will be asked to confirm when payments open.'})
        if action == 'billing-portal':
            if not billing.ready():
                return self.reply(503, {'error': 'Billing opens when payments are switched on.'})
            try:
                return self.reply(200, {'url': billing.portal(account.owner, self.public_url() + '/')})
            except billing.NotConfigured as error:
                return self.reply(503, {'error': str(error)})
        if action == 'signout-all':
            count = accounts.session_delete_all(DB, account.owner)
            self._renewed_cookie = None
            log.info('signed out everywhere id=%s sessions=%s', account.owner, count)
            return self.reply(200, {'ok': True}, policy.session_cookie('', self.headers, 0))
        return self.reply(404, {'error': 'Not found'})

    def delete_account(self, data):
        if not self.authorized():
            return self.reply(401, {'error': 'Please sign in.'})
        typed = data.get('email', '')
        if not isinstance(typed, str) or typed.strip().lower() != self.email.lower():
            return self.reply(400, {'error': 'Type your account email exactly to confirm.'})
        removed = accounts.delete_account(DB, account.owner)
        stored_designs.pop(account.owner, None)
        self._renewed_cookie = None
        log.info('account deleted id=%s login_removed=%s', account.owner, removed)
        return self.reply(200, {'ok': True, 'loginRemoved': removed}, policy.session_cookie('', self.headers, 0))

    def authorized(self):
        token = self.cookies().get('ffk', '')
        if accounts.enabled():
            found = accounts.session_find(DB, token)
            if not found:
                return False
            account.owner, self.email, expires = found
            now = time.time()
            if expires - now < policy.SESSION_SECONDS - policy.SESSION_RENEW_AFTER and accounts.session_renew(DB, token, now + policy.SESSION_SECONDS):
                self._renewed_cookie = policy.session_cookie(token, self.headers)
            return True
        expires = session_expires(token)
        if expires is None:
            return False
        # A sign-in in use keeps going: renewed (at most hourly) with a fresh cookie on this response.
        now = time.time()
        if expires - now < policy.SESSION_SECONDS - policy.SESSION_RENEW_AFTER and session_renew(token, now + policy.SESSION_SECONDS):
            self._renewed_cookie = policy.session_cookie(token, self.headers)
        return True

    def throttled(self):
        if policy.rate_limited(limiter, self.caller(), self.path.split('?')[0]):
            self.reply(429, {'error': 'Too many requests. Wait a moment and try again.', 'busy': True})
            return True
        return False

    def caller(self):
        return policy.client_ip(self.headers, self.client_address[0])

    def do_GET(self):
        self.guarded(self.handle_get)

    def do_POST(self):
        self.guarded(self.handle_post)

    def guarded(self, handler):
        """An unreachable account database gets a clear reply instead of a dropped connection."""
        try:
            handler()
        except accounts.StoreError as error:
            log.error('account database: %s', error)
            self.reply(503, {'error': 'The account database cannot be reached. Try again shortly.'})

    def handle_get(self):
        account.owner = None
        if accounts.enabled() and self.path.split('?')[0] in ('/auth/google', '/auth/callback'):
            return None if self.throttled() else self.google()
        if self.path.split('?')[0] in ('/health', '/healthz', '/api/health'):
            return self.health()
        if self.throttled():
            return
        if self.path == '/api/host/state':
            if not self.host_allowed():
                return self.reply(401, {'error': 'Open a current host link from your organizer.'})
            saved = json.loads(get('state') or '{"teams":[],"matches":[]}')
            return self.reply(200, {**policy.host_view(saved), 'brand': current_brand()})
        if self.path == '/api/wheel':
            # The final-map wheel: the organizer, or anyone with the host link (the broadcast screen), may watch.
            if not self.host_allowed():
                return self.reply(401, {'error': 'Open a current host link from your organizer.'})
            spin = json.loads(get('map_spin') or 'null')
            return self.reply(200, {'maps': WHEEL_MAPS, 'spin': spin, 'now': time.time(), 'brand': current_brand()})
        if self.path == '/api/account' and accounts.enabled():
            return self.account_info()
        if self.path.split('?')[0] == '/api/account/upi' and accounts.enabled():
            return self.upi_details()
        if self.path == '/api/admin/payments' and accounts.enabled():
            return self.admin_payments()
        if self.path == '/api/session' and accounts.enabled():
            signed_in = self.authorized()
            design = brand.for_email(self.email) if signed_in else 'general'
            # Stored with the workspace so its host and broadcast links, which carry no sign-in, look the same.
            if signed_in and stored_designs.get(account.owner) != design:
                if get('brand') != design:
                    put('brand', design)
                stored_designs[account.owner] = design
            return self.reply(200, {'brand': design, 'contact': os.environ.get('CONTACT_EMAIL', ''), 'business': {k: os.environ.get(v, '') for k, v in (('business', 'BUSINESS_NAME'), ('phone', 'CONTACT_PHONE'), ('address', 'CONTACT_ADDRESS'))}, 'accounts': True, 'google': accounts.google_enabled(), 'authenticated': signed_in, 'setup': False,
                                    **({'email': self.email, 'accountId': account.owner, 'databaseId': account.owner,
                                        'persistentStorage': bool(accounts.postgres_url()) or storage_persistent(),
                                        'matchQuota': self.match_quota()} if signed_in else {})})
        if self.path == '/api/session':
            setup = get('password') is None
            signed_in = self.authorized()
            return self.reply(200, {'brand': brand.without_accounts(), 'setup': setup, 'authenticated': signed_in, 'setupRequiresToken': setup and bool(os.environ.get('SETUP_TOKEN')),
                                    **({'persistentStorage': storage_persistent(), 'databaseId': database_id()} if signed_in else {})})
        if self.path == '/api/backup':
            # The whole tournament as one file the organizer keeps: survives a lost or wiped server.
            if not self.authorized(): return self.reply(401, {'error': 'Please sign in.'})
            payload = {'format': BACKUP_FORMAT, 'version': 1, 'savedAt': time.time(),
                       'state': json.loads(get('state') or '{"teams":[],"matches":[]}'),
                       'mapSpin': json.loads(get('map_spin') or 'null')}
            return self.reply(200, payload)
        if self.path == '/api/state':
            if not self.authorized(): return self.reply(401, {'error': 'Please sign in.'})
            return self.reply(200, json.loads(get('state') or '{"teams":[],"matches":[]}'))
        if self.path == '/api/ocr/status':
            if not self.authorized(): return self.reply(401, {'error': 'Please sign in.'})
            return self.reply(200, {'available': local_ocr.available(), 'scan': scanner() is not None, 'workers': scan_gate.workers})
        if self.path.startswith('/api/'): return self.reply(404, {'error': 'Not found'})
        self.static()

    # Pages link each script and style by a fingerprint of its content (?v=...), so browsers keep those for a year
    # and fetch again only what a deploy changed. Everything else is revalidated; /assets are kept for a week.
    COMPRESSIBLE = {'.html', '.js', '.css', '.svg', '.json', '.txt'}
    _gzipped = {}

    def static(self):
        route = self.path.split('?')[0]
        target = Path(self.translate_path(route))
        if target.is_dir():
            target = target / 'index.html'
        if not target.is_file():
            return super().do_GET()
        self._cache = 'public, max-age=604800' if route.startswith('/assets/') else 'no-cache'
        if target.suffix.lower() not in self.COMPRESSIBLE:
            return super().do_GET()
        content, tag = static_files.load(target)
        if self.path.partition('?')[2] == 'v=' + tag:
            self._cache = 'public, max-age=31536000, immutable'
        zipped = 'gzip' in self.headers.get('Accept-Encoding', '')
        etag = '"%s%s"' % (tag, '-gz' if zipped else '')
        if self.headers.get('If-None-Match') == etag:
            self.send_response(304)
            self.send_header('ETag', etag)
            return self.end_headers()
        body = content
        if zipped:
            body = self._gzipped.get((str(target), tag))
            if body is None:
                body = self._gzipped[str(target), tag] = gzip.compress(content, 6)
        self.send_response(200)
        self.send_header('Content-Type', self.guess_type(str(target)))
        if zipped:
            self.send_header('Content-Encoding', 'gzip')
        self.send_header('Vary', 'Accept-Encoding')
        self.send_header('ETag', etag)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def health(self):
        try:
            with quick() as db:
                db.execute('SELECT 1 FROM settings LIMIT 1').fetchall()
            database = 'ok'
        except sqlite3.Error as error:
            return self.reply(503, {'status': 'error', 'database': str(error)})
        if accounts.enabled() and accounts.postgres_url():
            # Still 200 so a host's health check does not block the deploy that is meant to fix it.
            problem = accounts.database_problem()
            database = problem or 'ok'
        age = backup.latest_backup_age(DB)
        self.reply(200, {'status': 'ok' if database == 'ok' else 'degraded', 'database': database, 'screenshotReader': scanner() is not None,
                         'lastBackupSecondsAgo': None if age is None else int(age),
                         # Customer accounts kept in Postgres are on a database outside this server, so they survive a redeploy.
                         'persistentStorage': bool(accounts.enabled() and accounts.postgres_url()) or storage_persistent()})

    def handle_post(self):
        account.owner = None
        if self.throttled():
            return
        if self.path == '/api/billing/webhook' and accounts.enabled():
            return self.billing_webhook()
        # Same-origin JSON requests prevent cross-site form submissions.
        if self.headers.get('Content-Type', '').split(';')[0] != 'application/json':
            return self.reply(415, {'error': 'JSON required'})
        origin = self.headers.get('Origin')
        host = self.headers.get('X-Forwarded-Host') or self.headers.get('Host')
        if origin and host:
            origin_host = origin.split('://', 1)[-1].split('/')[0].split(':')[0].lower()
            expected_host = host.split(',')[0].strip().split(':')[0].lower()
            if origin_host != expected_host:
                return self.reply(403, {'error': 'Origin rejected'})
        size, problem = policy.parse_content_length(self.headers.get('Content-Length'), self.path)
        if problem:
            return self.reply(413 if 'large' in problem else 400, {'error': problem})
        try:
            data = json.loads(self.rfile.read(size))
        except (ValueError, json.JSONDecodeError):
            return self.reply(400, {'error': 'Invalid request'})
        if not isinstance(data, dict):
            return self.reply(400, {'error': 'Invalid request'})
        if accounts.enabled() and self.path == '/api/account/delete':
            return self.delete_account(data)
        if accounts.enabled() and self.path in ('/api/account/profile', '/api/account/subscribe', '/api/account/billing-portal', '/api/account/signout-all'):
            return self.account_settings(data)
        if accounts.enabled() and self.path == '/api/account/pay':
            return self.upi_pay(data)
        if accounts.enabled() and self.path == '/api/billing/create-order':
            return self.account_checkout(data)
        if accounts.enabled() and self.path == '/api/billing/verify-payment':
            return self.billing_verify(data)
        if accounts.enabled() and self.path == '/api/admin/payments/decide':
            return self.admin_decide(data)
        if accounts.enabled() and self.path.startswith('/api/account/'):
            return self.account_post(data)
        if self.path == '/api/login':
            if accounts.enabled():
                return self.reply(404, {'error': 'Not found'})
            ip = self.caller()
            wait = throttle.retry_after(ip)
            if wait:
                log.warning('login locked out ip=%s', ip)
                return self.reply(429, {'error': f'Too many attempts. Try again in {max(1, wait // 60)} minute(s).'})
            password = data.get('password', '')
            if not isinstance(password, str):
                return self.reply(400, {'error': 'Invalid request'})
            stored = get('password')
            # Optional: with SETUP_TOKEN set on the host, only someone who knows it can create the first password.
            token = os.environ.get('SETUP_TOKEN', '')
            sent = data.get('setupToken', '')
            if not stored and token and not (isinstance(sent, str) and hmac.compare_digest(sent.encode(), token.encode())):
                return self.reply(403, {'error': 'Enter the setup token from your hosting settings.'})
            if not stored:
                if len(password) < 10: return self.reply(400, {'error': 'Use at least 10 characters.'})
                # Two first visits at once: only one password can be created; the other request loses.
                if not put_if_absent('password', policy.hash_password(password)):
                    return self.reply(409, {'error': 'The organizer password was just created on another device. Sign in with that password.'})
                stored = get('password')
                log.info('organizer password created ip=%s', ip)
            if not policy.verify_password(password, stored):
                throttle.failed(ip)
                log.warning('login failed ip=%s', ip)
                time.sleep(1)
                return self.reply(401, {'error': 'Incorrect password'})
            throttle.succeeded(ip)
            token = secrets.token_urlsafe(32)
            session_create(token, time.time() + policy.SESSION_SECONDS)
            return self.reply(200, {'ok': True}, policy.session_cookie(token, self.headers))
        if not self.authorized(): return self.reply(401, {'error': 'Please sign in.'})
        if self.path == '/api/wheel/spin':
            # The server draws the map (cryptographically random), so every screen lands on the same one.
            pool = data.get('maps', WHEEL_MAPS)
            if not isinstance(pool, list) or not all(isinstance(m, str) for m in pool):
                return self.reply(400, {'error': 'Send the maps as a list of names.'})
            pool = [m for m in WHEEL_MAPS if m in pool]
            if len(pool) < 2:
                return self.reply(400, {'error': 'Choose at least two maps for the wheel.'})
            spin = {'id': secrets.token_hex(8), 'maps': pool, 'result': secrets.choice(pool), 'at': time.time()}
            put('map_spin', json.dumps(spin))
            log.info('map wheel spun: %s from %s', spin['result'], ', '.join(pool))
            return self.reply(200, {'maps': WHEEL_MAPS, 'spin': spin, 'now': time.time(), 'brand': current_brand()})
        if self.path == '/api/state/restore':
            # Replace the tournament with a backup file. The current database is copied first, so a wrong file
            # can itself be undone from the server's backups folder.
            if data.get('format') != BACKUP_FORMAT or not isinstance(data.get('state'), dict):
                return self.reply(400, {'error': 'This is not an FFK War Desk backup file.'})
            restored = data['state']
            found = list(validate.problems(restored, restored))
            if found:
                return self.reply(422, {'error': 'Not restored: ' + str(found[0])})
            spin = data.get('mapSpin')
            if spin is not None and not (isinstance(spin, dict) and spin.get('result') in WHEEL_MAPS):
                spin = None
            try:
                if accounts.enabled() and accounts.postgres_url():
                    put('state_before_restore', get('state') or '{}')
                    safety = 'the database'
                else:
                    safety = backup.make_backup(accounts.workspace_path(DB, account.owner) if accounts.enabled() else DB)
            except Exception as error:  # never replace data without a copy of it
                log.error('restore refused, could not back up first: %s', error)
                return self.reply(500, {'error': 'Could not save a copy of the current data first, so nothing was changed.'})
            with connect() as db:
                db.execute('BEGIN IMMEDIATE')
                if accounts.enabled():
                    book, held = [db.execute('SELECT value FROM settings WHERE key=?', (key,)).fetchone() for key in ('match_usage', 'state')]
                    book = plans.ledger(json.loads(book[0]) if book else None, json.loads(held[0]) if held else {})
                    db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', ('match_usage', json.dumps(plans.record(book, restored))))
                db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', ('state', json.dumps(restored)))
                if spin is not None:
                    db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', ('map_spin', json.dumps(spin)))
            log.warning('tournament restored from a backup file (%d teams, %d matches); previous data kept in %s',
                        len(restored.get('teams', [])), len(restored.get('matches', [])), safety)
            return self.reply(200, {'ok': True, 'teams': len(restored.get('teams', [])), 'matches': len(restored.get('matches', []))})
        if self.path == '/api/host/access':
            key = get('host_access_key')
            if data.get('rotate') or not key:
                # In accounts mode the link names its workspace, so a host screen needs no sign-in.
                key = (account.owner + '.' if accounts.enabled() else '') + secrets.token_urlsafe(32)
                put('host_access_key', key)
            return self.reply(200, {'key': key})
        if self.path == '/api/matches/delete':
            match_id = data.get('id')
            if not isinstance(match_id, str) or not match_id:
                return self.reply(400, {'error': 'Select a saved match.'})
            # Read the latest roster/results in the same transaction as deletion.
            # A stale browser must never overwrite newer teams or other matches.
            with connect() as db:
                db.execute('BEGIN IMMEDIATE')
                row = db.execute('SELECT value FROM settings WHERE key=?', ('state',)).fetchone()
                current = json.loads(row[0]) if row else {'teams': [], 'matches': []}
                target = next((m for m in current['matches'] if m.get('id') == match_id), None)
                if target and current.get('war', {}).get('qualified', {}).get(target.get('stage')):
                    return self.reply(409, {'error': 'Reopen this set in Tournament before deleting its results.'})
                remaining = [m for m in current['matches'] if m.get('id') != match_id]
                if len(remaining) == len(current['matches']):
                    return self.reply(404, {'error': 'This match has already been removed. Refresh the page.'})
                if accounts.enabled():
                    row = db.execute('SELECT value FROM settings WHERE key=?', ('match_usage',)).fetchone()
                    book = plans.remove_match(plans.ledger(json.loads(row[0]) if row else None, current), match_id)
                    db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', ('match_usage', json.dumps(book)))
                current['matches'] = remaining
                db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', ('state', json.dumps(current)))
            return self.reply(200, current)
        if self.path == '/api/lobby/scan':
            engine = scanner()
            if engine is None:
                return self.reply(503, {'error': 'The screenshot reader is not installed on this server.'})
            try:
                raw = base64.b64decode(data['image'].split(',', 1)[-1], validate=True)
                from ocr_engine import lobby
                result = scan_gate.run(lobby.scan_lobby, raw)
                log.info('lobby scan ok bytes=%d slots=%d', len(raw), len(result['slots']))
                return self.reply(200, result)
            except Busy:
                return self.reply(429, {'error': 'Another screenshot is still being read. Trying again shortly.', 'busy': True})
            except TimedOut:
                return self.reply(504, {'error': 'Reading this screenshot took too long.'})
            except (KeyError, ValueError, TypeError) as error:
                return self.reply(400, {'error': 'Could not read this lobby screenshot: ' + str(error)})
            except Exception as error:
                log.exception('lobby scan failed')
                return self.reply(500, {'error': 'The screenshot reader failed: ' + str(error)})
        if self.path == '/api/slots':
            # This week's slot list replaces the built-in Set A teams; the roster is updated in one transaction.
            entries = data.get('entries')
            slots = None
            if entries is None:
                try:
                    slots = weekly.parse_slot_list(data.get('text'))
                except ValueError as error:
                    return self.reply(400, {'error': str(error)})
            elif not isinstance(entries, list) or not entries or not all(
                    isinstance(e, dict) and isinstance(e.get('slot'), int) and isinstance(e.get('players', []), list)
                    and all(isinstance(n, str) for n in e.get('players', [])) and isinstance(e.get('name', ''), str)
                    for e in entries):
                return self.reply(400, {'error': 'Send the slots as a list of {slot, name, players}.'})
            with connect() as db:
                db.execute('BEGIN IMMEDIATE')
                row = db.execute('SELECT value FROM settings WHERE key=?', ('state',)).fetchone()
                current = json.loads(row[0]) if row else {'teams': [], 'matches': []}
                if entries is None:
                    weekly.apply_set_a(current, slots, prefix='FFK ' if current_brand() == 'ffk' else '')
                else:
                    week = weekly.apply_lobby(current, entries)
                    # Optional: the list is this week's Set A or Set B, so match reading looks for these 12 teams.
                    if data.get('set') in ('A', 'B'):
                        weekly.suggest_set(current, [t['id'] for t in week], data['set'])
                db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', ('state', json.dumps(current)))
            return self.reply(200, current)
        if self.path == '/api/ocr':
            # The comparison reader shares the screenshot reader's queue and time limit.
            try:
                result = scan_gate.run(local_ocr.recognize, data['image'], data['boxes'])
                return self.reply(200, {'readings': result})
            except Busy:
                return self.reply(429, {'error': 'Another screenshot is still being read. Trying again shortly.', 'busy': True})
            except TimedOut:
                return self.reply(504, {'error': 'The comparison reader took too long.'})
            except Exception as error:
                return self.reply(400, {'error': 'Local OCR comparison unavailable: ' + str(error)})
        if self.path == '/api/ocr/scan':
            engine = scanner()
            if engine is None:
                return self.reply(503, {'error': 'The screenshot reader is not installed on this server.'})
            try:
                image = data['image']
                raw = base64.b64decode(image.split(',', 1)[-1], validate=True)
                started = time.time()
                result = scan_gate.run(engine.scan, raw, data.get('roster'), data.get('regions'))
                waits = scan_gate.last()
                log.info('scan ok seconds=%.1f queue=%.1f worker_start=%.1f bytes=%d panels=%d warnings=%d %s',
                         time.time() - started, waits['queue'], waits['worker_start'], len(raw),
                         len(result.get('panels', [])), len(result.get('warnings', [])), describe_timing(result.get('timing')))
                return self.reply(200, result)
            except Busy:
                return self.reply(429, {'error': 'Another screenshot is still being read. Trying again shortly.', 'busy': True})
            except TimedOut:
                log.error('scan timed out; reader stopped')
                return self.reply(504, {'error': 'Reading this screenshot took too long, so it was stopped. Try a smaller or cropped image, or enter results by hand.'})
            except (KeyError, ValueError, TypeError) as error:
                return self.reply(400, {'error': 'Could not read this screenshot: ' + str(error)})
            except Exception as error:
                log.exception('scan failed')
                return self.reply(500, {'error': 'The screenshot reader failed: ' + str(error)})
        if self.path == '/api/logout':
            self._renewed_cookie = None  # the cleared cookie below must be the last word
            if accounts.enabled():
                accounts.session_delete(DB, self.cookies().get('ffk', ''))
            else:
                session_delete(self.cookies().get('ffk', ''))
            return self.reply(200, {'ok': True}, policy.session_cookie('', self.headers, 0))
        if self.path == '/api/state':
            if not isinstance(data.get('teams'), list) or not isinstance(data.get('matches'), list):
                return self.reply(400, {'error': 'Invalid war data'})
            limit = plans.match_limit(self.subscription()) if accounts.enabled() else None
            quota = None
            with connect() as db:
                db.execute('BEGIN IMMEDIATE')
                row = db.execute('SELECT value FROM settings WHERE key=?', ('state',)).fetchone()
                previous = json.loads(row[0]) if row else {}
                old_war, new_war = previous.get('war') or {}, data.get('war') or {}
                for stage in ('A', 'B', 'C'):
                    if not old_war.get('qualified', {}).get(stage):
                        continue
                    if not new_war.get('qualified', {}).get(stage):
                        # Reopening an upstream set must invalidate dependent results.
                        if (stage != 'C' and new_war.get('qualified', {}).get('C')) or new_war.get('cs'):
                            return self.reply(409, {'error': 'Reopening a set must clear downstream qualification and CS results.'})
                        continue
                    old_matches = [m for m in previous.get('matches', []) if m.get('stage') == stage]
                    new_matches = [m for m in data['matches'] if m.get('stage') == stage]
                    old_members = old_war.get('groups', {}).get(stage) if stage != 'C' else sum((old_war.get('qualified', {}).get(s, []) for s in ('A', 'B')), [])
                    new_members = new_war.get('groups', {}).get(stage) if stage != 'C' else sum((new_war.get('qualified', {}).get(s, []) for s in ('A', 'B')), [])
                    if old_matches != new_matches or old_members != new_members or old_war['qualified'][stage] != new_war['qualified'][stage]:
                        return self.reply(409, {'error': 'Reopen Set ' + stage + ' in Tournament before changing its results or qualifiers.'})
                problem = validate.check_update(previous, data)
                if problem:
                    log.warning('state save refused: %s', problem)
                    return self.reply(422, {'error': 'Not saved: ' + problem})
                if accounts.enabled():
                    # Counted inside this transaction, so two tabs saving at once cannot both take the last match.
                    row = db.execute('SELECT value FROM settings WHERE key=?', ('match_usage',)).fetchone()
                    book, added = plans.add_matches(plans.ledger(json.loads(row[0]) if row else None, previous), previous, data)
                    if added and limit is not None and len(book['ids']) > limit:
                        return self.reply(402, {'error': f'The Free plan includes {limit} matches a month, and you have used them. '
                                                         f'You can save more from {plans.next_month()}, or choose Pro for unlimited matches.', 'limit': True})
                    db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', ('match_usage', json.dumps(book)))
                    quota = plans.quota(book, limit)
                db.execute('INSERT OR REPLACE INTO settings VALUES (?,?)', ('state', json.dumps(data)))
            return self.reply(200, {'ok': True, **({'matchQuota': quota} if quota else {})})
        self.reply(404, {'error': 'Not found'})

def lan_address():
    """This computer's address on the local network (other devices use it to open the desk)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(('10.255.255.255', 1))
            return probe.getsockname()[0]
    except OSError:
        return None


def _project_python():
    """The project's own Python (.venv, set up by start.bat / start.sh), which has the screenshot reader."""
    for candidate in (ROOT / '.venv' / 'Scripts' / 'python.exe', ROOT / '.venv' / 'bin' / 'python'):
        if candidate.exists():
            return candidate
    return None


def _relaunch_with_reader():
    """Started with a Python that lacks the reader (e.g. plain `python server.py`)? Run under the project's
    Python instead, so screenshots are never silently read by the slow, weaker browser reader."""
    import subprocess, sys
    venv = _project_python()
    if scanner() is not None or venv is None or os.environ.get('FFK_RELAUNCHED'):
        return
    if Path(sys.executable).resolve() == venv.resolve():
        return
    print(f'Screenshot reader missing in {sys.executable}; restarting with {venv}', flush=True)
    try:
        code = subprocess.call([str(venv), str(Path(__file__).resolve()), *sys.argv[1:]],
                               env={**os.environ, 'FFK_RELAUNCHED': '1'})
    except KeyboardInterrupt:
        code = 0
    raise SystemExit(code)


if __name__ == '__main__':
    _relaunch_with_reader()
    port = int(os.environ.get('PORT', '8080'))
    init_db()
    backup.start_scheduler(DB, log.info)
    print(f'FFK War Desk: http://localhost:{port}', flush=True)
    lan = lan_address()
    if lan and not lan.startswith('127.'):
        print(f'Other devices on this network: http://{lan}:{port}', flush=True)
    print('Screenshot reader: ' + (f'ready (server-side OCR; {reader_settings()})' if scanner() else
          'not installed, the browser reader will be used. Install it with: pip install -r requirements-docker.txt'), flush=True)
    if accounts.enabled():
        print('Accounts: Supabase sign-in, ' + ('data in Postgres.' if accounts.postgres_url() else 'one SQLite file per account (needs a persistent disk).'), flush=True)
    elif get('password') is None:
        print('First visit: create the organizer password.', flush=True)
    if os.environ.get('BACKUP_HOURS', '6') not in ('0', '0.0'):
        print(f'Backups: every {os.environ.get("BACKUP_HOURS", "6")} h into {backup.backup_dir(DB)} (keeping {os.environ.get("BACKUP_KEEP", "30")})', flush=True)
    if policy.on_railway():
        print("Client addresses come from Railway's X-Real-IP header.", flush=True)
    elif os.environ.get('RENDER') or os.environ.get('FLY_APP_NAME') or os.environ.get('TRUST_PROXY'):
        print(f'Trusting {policy.trusted_hops()} reverse proxy hop(s) for client addresses.', flush=True)
    if scanner() is not None:
        scan_gate.prewarm()  # readers load their models now, so the first screenshot is read at full speed
    WarDeskServer(('0.0.0.0', port), Handler).serve_forever()
