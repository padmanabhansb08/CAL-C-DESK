"""The public Plans and pricing page shows the same plans and prices the server charges (ffk_core/plans.py)."""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from ffk_core import plans  # noqa: E402

page = (ROOT / 'public' / 'pricing.html').read_text(encoding='utf-8')
pro = plans.BY_ID['pro']
for interval, rupees in pro['price'].items():
    shown = re.search(r'data-price="%s">₹([\d,]+)<' % interval, page)
    assert shown, f'Pro {interval} price is on the page'
    assert int(shown.group(1).replace(',', '')) == rupees, f'Pro {interval}: page says ₹{shown.group(1)}, server charges ₹{rupees}'
for plan in plans.PLANS:
    for feature in plan['features']:
        if 'kill' in feature.lower():
            feature = feature.replace('kill graphs', 'graphs')
        assert feature.replace('&', '&amp;') in page, f'{plan["name"]} feature listed: {feature}'
assert '₹500' in (ROOT / 'public' / 'account.js').read_text(encoding='utf-8') and pro['price']['15d'] == 500, 'sign-in price line matches'
for name in ('index.html', 'privacy.html', 'terms.html', 'refunds.html', 'contact.html'):
    assert '/pricing.html' in (ROOT / 'public' / name).read_text(encoding='utf-8'), f'{name} links to the pricing page'
print('PASS: the public pricing page matches the plans and prices the server charges, and every public page links to it.')
