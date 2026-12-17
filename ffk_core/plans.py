"""Plans, subscriptions and usage for customer accounts.

Everything the Account page shows about plans comes from here, so prices and features are edited in one place.
No money moves yet: payments are added last (see billing.py). Until then every account is on the Free plan in
"early access", which means nothing is blocked; ENFORCE_LIMITS switches the plan limits on later.
"""
import time

# Prices are placeholders until the real ones are decided. Amounts are in rupees, per month, and per year paid at once.
CURRENCY = 'INR'
ENFORCE_LIMITS = False

PLANS = [
    {'id': 'free', 'name': 'Free', 'tagline': 'Run your first tournaments',
     'price': {'month': 0, 'year': 0},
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
     'price': {'month': 299, 'year': 2999},
     'limits': {'matchesPerMonth': None, 'templates': None},
     'features': [
         'Everything in Free',
         'Unlimited matches',
         'Unlimited scoreboard templates',
         'Host and broadcast links for your stream',
         'Email support',
     ]},
    {'id': 'studio', 'name': 'Studio', 'tagline': 'For teams and tournament brands',
     'price': {'month': 799, 'year': 7999},
     'limits': {'matchesPerMonth': None, 'templates': None},
     'features': [
         'Everything in Pro',
         'Your own logo and colours on every picture',
         'Several organizers on one account (coming soon)',
         'Priority support',
     ]},
]
BY_ID = {plan['id']: plan for plan in PLANS}
INTERVALS = ('month', 'year')
STATUSES = ('early_access', 'complimentary', 'trialing', 'active', 'past_due', 'canceled')


def catalog():
    return PLANS


def subscription(saved, complimentary=False):
    """The account's plan as the page shows it. `saved` is whatever billing stored for it (nothing yet)."""
    saved = saved if isinstance(saved, dict) else {}
    if complimentary:  # the owner's own account is not billed
        return {'plan': 'studio', 'status': 'complimentary', 'interval': None, 'currentPeriodEnd': None, 'cancelAtPeriodEnd': False}
    plan = saved.get('plan') if saved.get('plan') in BY_ID else 'free'
    status = saved.get('status') if saved.get('status') in STATUSES else 'early_access'
    interval = saved.get('interval') if saved.get('interval') in INTERVALS else None
    end = saved.get('currentPeriodEnd')
    return {'plan': plan, 'status': status, 'interval': interval,
            'currentPeriodEnd': end if isinstance(end, (int, float)) else None,
            'cancelAtPeriodEnd': bool(saved.get('cancelAtPeriodEnd'))}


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
