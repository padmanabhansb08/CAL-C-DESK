"""Plans, subscriptions and usage for customer accounts.

Everything the Account page shows about plans comes from here, so prices and features are edited in one place.
The monthly match limit is enforced by the server when a match is saved (ENFORCE_LIMITS switches it off). The
template limit is only stated: templates are kept in the customer's browser, where the server cannot count them.
"""
import datetime
import time

# Amounts are in rupees for one period: 15 days, 30 days or a year.
CURRENCY = 'INR'
ENFORCE_LIMITS = True
# A match deleted this soon after saving does not count: automatic saves offer Undo, and a wrong save is no use to anyone.
UNDO_SECONDS = 600
_INDIA = datetime.timezone(datetime.timedelta(hours=5, minutes=30))  # months turn over at midnight in India

PLANS = [
    {'id': 'free', 'name': 'Free', 'tagline': 'Run your first tournaments',
     'price': {'15d': 0, '30d': 0, 'year': 0},
     'limits': {'matchesPerMonth': 2, 'templates': 1},
     'features': [
         'Read screenshots and zip files',
         'Overall and per-match standings',
         'Points-table pictures and kill graphs',
         'Map wheel',
         '2 matches a month',
         '1 saved scoreboard template',
     ]},
    {'id': 'pro', 'name': 'Pro', 'tagline': 'For organizers who run every week', 'highlight': True,
     'price': {'15d': 500, '30d': 700, 'year': 4745},
     'limits': {'matchesPerMonth': None, 'templates': None},
     'features': [
         'Everything in Free',
         'Unlimited matches',
         'Unlimited scoreboard templates',
         'Host and broadcast links for your stream',
         'Email support',
     ]},
]
# What the owner's own account pays for Pro. The server picks these by who is signed in; customers never see or get them.
OWNER_PRICES = {'pro': {'15d': 10, '30d': 100, 'year': 1000}}
BY_ID = {plan['id']: plan for plan in PLANS}
# How long one payment lasts: 15 days, 30 days or a year.
INTERVALS = ('15d', '30d', 'year')
INTERVAL_DAYS = {'15d': 15, '30d': 30, 'year': 365}
STATUSES = ('early_access', 'complimentary', 'trialing', 'active', 'past_due', 'canceled', 'expired')


def catalog(owner=False):
    if not owner:
        return PLANS
    return [{**plan, 'price': OWNER_PRICES.get(plan['id'], plan['price'])} for plan in PLANS]


def subscription(saved, complimentary=False, now=None):
    """The account's plan as the page shows it. `saved` is whatever billing stored for it. A paid period that has
    run out counts as the Free plan again ("expired"), so nothing stays unlocked for good."""
    saved = saved if isinstance(saved, dict) else {}
    end_saved = saved.get('currentPeriodEnd')
    paid_now = (saved.get('plan') in BY_ID and saved.get('plan') != 'free' and saved.get('status') in ('active', 'trialing')
                and isinstance(end_saved, (int, float)) and end_saved > (time.time() if now is None else now))
    if complimentary and not paid_now:  # the owner's own account is not billed, but a real payment (a test) still shows
        return {'plan': 'pro', 'status': 'complimentary', 'interval': None, 'currentPeriodEnd': None, 'cancelAtPeriodEnd': False}
    plan = saved.get('plan') if saved.get('plan') in BY_ID else 'free'
    status = saved.get('status') if saved.get('status') in STATUSES else 'early_access'
    interval = saved.get('interval') if saved.get('interval') in INTERVALS else None
    end = saved.get('currentPeriodEnd')
    end = end if isinstance(end, (int, float)) else None
    result = {'plan': plan, 'status': status, 'interval': interval, 'currentPeriodEnd': end,
              'cancelAtPeriodEnd': bool(saved.get('cancelAtPeriodEnd'))}
    if plan != 'free' and status in ('active', 'trialing') and end is not None and end < (time.time() if now is None else now):
        result.update({'plan': 'free', 'status': 'expired', 'previousPlan': plan})
    return result


def amount(plan, interval, owner=False):
    return ((owner and OWNER_PRICES.get(plan)) or BY_ID[plan]['price'])[interval]


def grant(saved, plan, interval, now):
    """The subscription after one paid period is added. Paying again before the end adds on to the days left."""
    saved = saved if isinstance(saved, dict) else {}
    end = saved.get('currentPeriodEnd')
    start = now
    if saved.get('plan') == plan and saved.get('status') in ('active', 'trialing') and isinstance(end, (int, float)) and end > now:
        start = end
    return {'plan': plan, 'status': 'active', 'interval': interval, 'currentPeriodEnd': start + INTERVAL_DAYS[interval] * 86400,
            'cancelAtPeriodEnd': False, 'provider': 'upi'}


def clean_ref(value):
    """A UPI reference (UTR) as typed from a payment app: 8 to 30 letters and digits, usually 12 digits."""
    if not isinstance(value, str):
        return None
    text = ''.join(value.split())
    return text.upper() if 8 <= len(text) <= 30 and text.isalnum() and text.isascii() else None


def month_of(now=None):
    return datetime.datetime.fromtimestamp(time.time() if now is None else now, _INDIA).strftime('%Y-%m')


def next_month(now=None):
    """When the count starts again, as people read it: "1 January"."""
    day = datetime.datetime.fromtimestamp(time.time() if now is None else now, _INDIA)
    return '1 ' + (day.replace(day=28) + datetime.timedelta(days=7)).strftime('%B')


def _created(match):
    try:
        return datetime.datetime.fromisoformat(str(match.get('created', '')).replace('Z', '+00:00')).timestamp()
    except (ValueError, OverflowError, OSError):
        return None


def _matches(state):
    matches = state.get('matches') if isinstance(state, dict) else None
    return [m for m in matches if isinstance(m, dict) and isinstance(m.get('id'), str)] if isinstance(matches, list) else []


def ledger(saved, state, now=None):
    """The matches saved this month as {'month', 'ids': {match id: when}}. Kept apart from the tournament, so deleting
    matches or starting a new set does not start the count again. An account from before the ledger is counted once
    from its saved matches."""
    now = time.time() if now is None else now
    month = month_of(now)
    if isinstance(saved, dict) and isinstance(saved.get('ids'), dict):
        return {'month': month, 'ids': dict(saved['ids']) if saved.get('month') == month else {}}
    return record({'month': month, 'ids': {}}, state, now)


def record(book, state, now=None):
    """Counts matches brought in by a backup file, by the date they carry. Never refuses: it is the customer's own data."""
    ids = dict(book['ids'])
    for match in _matches(state):
        created = _created(match)
        if created is not None and month_of(created) == book['month']:
            ids.setdefault(match['id'], created)
    return {'month': book['month'], 'ids': ids}


def add_matches(book, previous, new, now=None):
    """The ledger after a save, and how many matches that save adds."""
    known = {m['id'] for m in _matches(previous)} | set(book['ids'])
    added = {m['id'] for m in _matches(new)} - known
    stamp = time.time() if now is None else now
    return {'month': book['month'], 'ids': {**book['ids'], **{mid: stamp for mid in added}}}, len(added)


def remove_match(book, match_id, now=None):
    """The ledger after a delete: a match undone within a few minutes is given back, an older one still counts."""
    saved_at = book['ids'].get(match_id)
    if not isinstance(saved_at, (int, float)) or (time.time() if now is None else now) - saved_at > UNDO_SECONDS:
        return book
    return {'month': book['month'], 'ids': {mid: at for mid, at in book['ids'].items() if mid != match_id}}


def match_limit(subscription):
    """Matches a month on this plan, or None when nothing is limited."""
    return BY_ID[subscription['plan']]['limits']['matchesPerMonth'] if ENFORCE_LIMITS else None


def quota(book, limit, now=None):
    return {'used': len(book['ids']), 'limit': limit, 'resets': next_month(now)}


def usage(state, book):
    """What the Usage tab shows."""
    teams = state.get('teams') if isinstance(state, dict) else None
    return {'matchesThisMonth': len(book['ids']), 'matchesTotal': len(_matches(state)), 'teams': len(teams) if isinstance(teams, list) else 0,
            'month': book['month'], 'resets': next_month(), 'enforced': ENFORCE_LIMITS}


def clean_name(value):
    """A display name: one line of text, at most 60 characters."""
    if not isinstance(value, str):
        return None
    name = ' '.join(''.join(ch for ch in value if ch.isprintable()).split())
    return name[:60]
