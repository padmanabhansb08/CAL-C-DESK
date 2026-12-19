"""The one place payments will plug in.

Nothing is connected yet, so `ready()` is False and the Account page offers "Notify me" instead of "Subscribe".
When a payment provider is chosen (Razorpay or Stripe, say), this module is the only server code that changes:

  * checkout(owner, email, plan, interval, return_url) -> URL of the provider's hosted payment page
  * portal(owner, return_url)                          -> URL where the customer manages card, invoices and cancels
  * handle_webhook(headers, body)                      -> verifies the provider's signature, then stores the result
                                                          through `store(owner, plan, status, interval, period_end, ...)`

The customer's card number never touches this server: the provider's page collects it.
"""


import io, os, re, urllib.parse

# ---- UPI: customers pay your own UPI ID, you approve each payment by hand. No fee, no provider.
# UPI_ID (for example name@bank) switches it on; UPI_NAME is the name shown in the customer's payment app.
_UPI_ID = re.compile(r'^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9.-]{1,32}$')


def upi():
    """{'id', 'name'} when UPI payments are switched on, else None."""
    pa = os.environ.get('UPI_ID', '').strip()
    if not _UPI_ID.match(pa):
        return None
    return {'id': pa, 'name': (os.environ.get('UPI_NAME') or 'War Desk').strip()[:40]}


def upi_link(amount, note):
    details = upi()
    query = urllib.parse.urlencode({'pa': details['id'], 'pn': details['name'], 'am': '%.2f' % amount, 'cu': 'INR', 'tn': note[:40]},
                                   quote_via=urllib.parse.quote)
    return 'upi://pay?' + query


def upi_qr_svg(link):
    """The payment link as a QR picture (SVG text), or None when the QR library is missing."""
    try:
        import segno
    except ImportError:
        return None
    out = io.BytesIO()
    segno.make(link, error='m').save(out, kind='svg', border=2, dark='#000000', light='#ffffff', xmldecl=False, omitsize=True, nl=False)
    return out.getvalue().decode()


class NotConfigured(Exception):
    pass


def ready():
    return False


def checkout(owner, email, plan, interval, return_url):
    raise NotConfigured('Payments are not switched on yet.')


def portal(owner, return_url):
    raise NotConfigured('Payments are not switched on yet.')
