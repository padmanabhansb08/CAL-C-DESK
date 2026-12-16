"""Customer accounts through Supabase Auth (email and Google), one private workspace per account.

Switched on by SUPABASE_URL and SUPABASE_ANON_KEY. Without them the desk keeps its single organizer password.
The browser never talks to Supabase directly: the server signs people in, then issues its own session cookie.

Storage: with DATABASE_URL (Supabase Postgres) every workspace and session is kept there and survives redeploys.
Without it, each account gets its own SQLite file beside the main database, which needs a persistent disk."""
import base64
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from pathlib import Path

from ffk_core import policy

OWNER = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
_ready = set()


def enabled():
    return bool(os.environ.get('SUPABASE_URL') and os.environ.get('SUPABASE_ANON_KEY'))


def google_enabled():
    return os.environ.get('GOOGLE_SIGN_IN', '1') != '0'


def postgres_url():
    return os.environ.get('DATABASE_URL', '')


class AuthError(Exception):
    """A message that is safe to show the person signing in."""


# ---- Supabase Auth ------------------------------------------------------------------------------------------
def _call(method, path, body=None, token=None):
    url = os.environ['SUPABASE_URL'].rstrip('/') + '/auth/v1/' + path
    key = os.environ['SUPABASE_ANON_KEY']
    request = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode(),
                                     headers={'apikey': key, 'Authorization': 'Bearer ' + (token or key),
                                              'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            return json.loads(response.read() or b'{}')
    except urllib.error.HTTPError as error:
        try:
            detail = json.loads(error.read() or b'{}')
        except ValueError:
            detail = {}
        if error.code == 429:
            raise AuthError('Too many attempts. Wait a few minutes and try again.')
        if error.code >= 500:
            raise AuthError('The sign-in service is having trouble. Try again shortly.')
        raise AuthError(detail.get('msg') or detail.get('error_description') or detail.get('message') or 'Sign-in failed.')
    except (urllib.error.URLError, TimeoutError, ValueError):
        raise AuthError('Cannot reach the sign-in service. Try again shortly.')


def _identity(user):
    """(account id, email) for a confirmed user; anything else is refused."""
    owner = str((user or {}).get('id', ''))
    if not OWNER.match(owner):
        raise AuthError('Sign-in failed.')
    if not (user.get('email_confirmed_at') or user.get('confirmed_at')):
        raise AuthError('Confirm your email first: open the link we sent you, then sign in.')
    return owner, str(user.get('email', ''))


def sign_in(email, password):
    return _identity(_call('POST', 'token?grant_type=password', {'email': email, 'password': password}).get('user'))


def sign_up(email, password, redirect):
    _call('POST', 'signup?redirect_to=' + urllib.parse.quote(redirect, safe=''), {'email': email, 'password': password})


def send_reset(email, redirect):
    _call('POST', 'recover?redirect_to=' + urllib.parse.quote(redirect, safe=''), {'email': email})


def set_password(access_token, password):
    """Used from the emailed reset link, whose token proves control of the mailbox."""
    _call('PUT', 'user', {'password': password}, token=access_token)


def google_start(redirect):
    """The Google sign-in address and the one-time secret to keep in a cookie (PKCE)."""
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b'=').decode()
    query = urllib.parse.urlencode({'provider': 'google', 'redirect_to': redirect,
                                    'code_challenge': challenge, 'code_challenge_method': 's256'})
    return os.environ['SUPABASE_URL'].rstrip('/') + '/auth/v1/authorize?' + query, verifier


def google_finish(code, verifier):
    return _identity(_call('POST', 'token?grant_type=pkce', {'auth_code': code, 'code_verifier': verifier}).get('user'))


class StoreError(Exception):
    """The account database cannot be used. The message never contains the connection string."""


def explain(error):
    """A plain reason for a database failure, chosen from known messages so nothing secret is repeated."""
    text = str(error).lower()
    for needle, reason in (
            ('password authentication failed', 'wrong database password'),
            ('could not translate host name', 'the host name in DATABASE_URL is wrong (an @ in the password does this)'),
            ('tenant or user not found', 'wrong user name or region: copy the Session pooler string again'),
            ('tenant/user', 'wrong user name or region: copy the Session pooler string again'),
            ('network is unreachable', 'the server cannot reach that address: use the Session pooler string, not Direct'),
            ('timeout', 'the database did not answer in time'),
            ('connection refused', 'the database refused the connection: check the port'),
            ('invalid', 'DATABASE_URL is not a valid connection string'),
            ('missing "="', 'DATABASE_URL is not a valid connection string (check for quotes or spaces)')):
        if needle in text:
            return reason
    return 'connection failed (' + type(error).__name__ + ')'


def database_problem():
    """None when the Postgres account database answers, otherwise why it does not."""
    try:
        with _postgres() as cursor:
            cursor.execute('SELECT 1')
        return None
    except StoreError as error:
        return str(error)


# ---- Storage ------------------------------------------------------------------------------------------------
class _PostgresWorkspace:
    """The few statements the server runs on its settings table, scoped to one account."""

    def __init__(self, cursor, owner):
        self.cursor, self.owner = cursor, owner

    def execute(self, sql, params=()):
        if sql == 'BEGIN IMMEDIATE':  # one writer per account at a time
            self.cursor.execute('SELECT pg_advisory_xact_lock(hashtext(%s))', (self.owner,))
        elif sql == 'SELECT value FROM settings WHERE key=?':
            self.cursor.execute('SELECT value FROM ffk_settings WHERE owner=%s AND key=%s', (self.owner, *params))
        elif sql == 'INSERT OR REPLACE INTO settings VALUES (?,?)':
            self.cursor.execute('INSERT INTO ffk_settings VALUES (%s,%s,%s) ON CONFLICT (owner,key) DO UPDATE SET value=EXCLUDED.value',
                                (self.owner, *params))
        elif sql == 'INSERT OR IGNORE INTO settings VALUES (?,?)':
            self.cursor.execute('INSERT INTO ffk_settings VALUES (%s,%s,%s) ON CONFLICT DO NOTHING', (self.owner, *params))
        else:
            raise RuntimeError('Statement not supported for account storage: ' + sql)
        return self.cursor


@contextmanager
def _postgres():
    import psycopg2
    try:
        connection = psycopg2.connect(postgres_url(), connect_timeout=10)
    except psycopg2.Error as error:
        raise StoreError(explain(error)) from None
    try:
        with connection, connection.cursor() as cursor:  # commits, or rolls back on an error
            if 'postgres' not in _ready:
                # Row level security with no policies: Supabase's public REST API can read neither table.
                cursor.execute('CREATE TABLE IF NOT EXISTS ffk_settings (owner TEXT, key TEXT, value TEXT NOT NULL, PRIMARY KEY (owner, key))')
                cursor.execute('CREATE TABLE IF NOT EXISTS ffk_sessions (token_hash TEXT PRIMARY KEY, owner TEXT NOT NULL, email TEXT NOT NULL, expires DOUBLE PRECISION NOT NULL)')
                cursor.execute('ALTER TABLE ffk_settings ENABLE ROW LEVEL SECURITY')
                cursor.execute('ALTER TABLE ffk_sessions ENABLE ROW LEVEL SECURITY')
            yield cursor
        _ready.add('postgres')
    except psycopg2.Error as error:
        raise StoreError(explain(error)) from None
    finally:
        connection.close()


@contextmanager
def _sqlite(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(path, timeout=30)
    try:
        yield db
        db.commit()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def workspace_path(main_db, owner):
    if not OWNER.match(owner):
        raise ValueError('Unknown account')
    return Path(main_db).parent / 'accounts' / (owner + '.sqlite3')


@contextmanager
def workspace(main_db, owner):
    """One account's settings store. Another account's data is unreachable through it."""
    if not OWNER.match(owner):
        raise ValueError('Unknown account')
    if postgres_url():
        with _postgres() as cursor:
            yield _PostgresWorkspace(cursor, owner)
    else:
        with _sqlite(workspace_path(main_db, owner)) as db:
            db.execute('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
            yield db


def _sessions(main_db, sql, params):
    """Run one statement on the sessions table of whichever store is in use; returns (first row, rows changed)."""
    if postgres_url():
        with _postgres() as cursor:
            cursor.execute(sql.replace('?', '%s').replace('account_sessions', 'ffk_sessions'), params)
            return (cursor.fetchone() if cursor.description else None), cursor.rowcount
    with _sqlite(Path(main_db)) as db:
        db.execute('CREATE TABLE IF NOT EXISTS account_sessions (token_hash TEXT PRIMARY KEY, owner TEXT NOT NULL, email TEXT NOT NULL, expires REAL NOT NULL)')
        cursor = db.execute(sql, params)
        return (cursor.fetchone() if cursor.description else None), cursor.rowcount


def session_create(main_db, token, owner, email, expires):
    _sessions(main_db, 'DELETE FROM account_sessions WHERE expires <= ?', (time.time(),))
    _sessions(main_db, 'INSERT INTO account_sessions VALUES (?,?,?,?)', (policy.hash_token(token), owner, email, expires))


def session_find(main_db, token):
    """(account id, email, expires) for a live session, else None."""
    if not token:
        return None
    row, _ = _sessions(main_db, 'SELECT owner, email, expires FROM account_sessions WHERE token_hash=?', (policy.hash_token(token),))
    return row if row and row[2] > time.time() else None


def session_renew(main_db, token, expires):
    return _sessions(main_db, 'UPDATE account_sessions SET expires=? WHERE token_hash=?', (expires, policy.hash_token(token)))[1] == 1


def session_delete(main_db, token):
    _sessions(main_db, 'DELETE FROM account_sessions WHERE token_hash=?', (policy.hash_token(token),))
