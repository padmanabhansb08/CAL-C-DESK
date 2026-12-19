"""Plans, subscriptions and usage for customer accounts.

Everything the Account page shows about plans comes from here, so prices and features are edited in one place.
No money moves yet: payments are added last (see billing.py). Until then every account is on the Free plan in
"early access", which means nothing is blocked; ENFORCE_LIMITS switches the plan limits on later.
"""
import time

# Amounts are in rupees for one period: 15 days, 30 days or a year.
CURRENCY = 'INR'
ENFORCE_LIMITS = False

PLANS = [
    {'id': 'free', 'name': 'Free', 'tagline': 'Run your first tournaments',
     'price': {'15d': 0, '30d': 0, 'year': 0},
     'limits': {'matchesPerMonth': 12, 'templates': 1},
     'features': [
         'Read screenshots and zip files',
         'Overall and per-match standings',
         'Points-table pictures and kill graphs',
         'Map wheel',
         '12 matches a month',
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
# What the owner pays to try a real payment end to end (any period). Only the owner account can use it.
TEST_AMOUNT = 10
BY_ID = {plan['id']: plan for plan in PLANS}
# How long one payment lasts: 15 days, 30 days or a year.
INTERVALS = ('15d', '30d', 'year')
INTERVAL_DAYS = {'15d': 15, '30d': 30, 'year': 365}
STATUSES = ('early_access', 'complimentary', 'trialing', 'active', 'past_due', 'canceled', 'expired')


def catalog():
    return PLANS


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


def amount(plan, interval):
    return BY_ID[plan]['price'][interval]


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


def usage(state):
    """What this account has used: matches saved in the current calendar month, and its teams."""
    matches = state.get('matches') if isinstance(state, dict) else None
    teams = state.get('teams') if isinstance(state, dict) else None
    matches = matches if isinstance(matches, list) else []
    now = time.gmtime()
    month = '%04d-%02d' % (now.tm_year, now.tm_mon)
    this_month = sum(1 for m in matches if isinstance(m, dict) and str(m.get('created', ''))[:7] == month)
    return {'matchesThisMonth': this_month, 'matchesTotal': len(matches), 'teams': len(teams) if isinstance(teams, list) else 0,
            'month': month, 'enforced': ENFORCE_LIMITS}


def clean_name(value):
    """A display name: one line of text, at most 60 characters."""
    if not isinstance(value, str):
        return None
    name = ' '.join(''.join(ch for ch in value if ch.isprintable()).split())
    return name[:60]
