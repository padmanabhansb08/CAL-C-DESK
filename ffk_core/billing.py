"""Everything about taking payment lives here. Two ways, and either can be on:

  * Razorpay (ready() is True when its keys are set): Razorpay's payment window opens on our page, the customer pays by UPI,
    card or netbanking, and the plan switches on by itself once the payment is confirmed.
  * UPI to your own ID (upi() is set): the customer pays you and sends the reference; you approve it by hand.

The customer's card number never touches this server: Razorpay's page collects it.
"""


import base64, hashlib, hmac, io, json, os, re, time, urllib.error, urllib.parse, urllib.request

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


class GatewayError(Exception):
    """The payment company refused or could not be reached. The message is safe to show the customer."""


# ---- Razorpay Standard Checkout: our server makes an order, the customer pays in Razorpay's own window on our page, and we
# confirm the payment with Razorpay before switching a plan on.
# RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET switch it on (test keys work the same way). RAZORPAY_WEBHOOK_SECRET lets Razorpay
# tell us about payments even when the customer closes the page before coming back.
def _keys():
    return os.environ.get('RAZORPAY_KEY_ID', '').strip(), os.environ.get('RAZORPAY_KEY_SECRET', '').strip()


def ready():
    key_id, secret = _keys()
    return bool(key_id and secret)


def _call(method, path, body=None):
    key_id, secret = _keys()
    base = os.environ.get('RAZORPAY_API', 'https://api.razorpay.com/v1').rstrip('/')
    token = base64.b64encode(f'{key_id}:{secret}'.encode()).decode()
    request = urllib.request.Request(base + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                     headers={'Content-Type': 'application/json', 'Authorization': 'Basic ' + token})
    try:
        with urllib.request.urlopen(request, timeout=20) as reply:
            return json.loads(reply.read() or b'{}')
    except urllib.error.HTTPError as error:
        if error.code == 401:
            # Our keys, not the customer's doing. It is not passed on as a 401, which the app reads as "signed out".
            raise GatewayError('Online payment is unavailable: the payment keys were refused. Please try again later.')
        try:
            detail = json.loads(error.read() or b'{}').get('error', {}).get('description')
        except ValueError:
            detail = None
        raise GatewayError(detail or 'The payment service refused the request.')
    except (urllib.error.URLError, TimeoutError, ValueError):
        raise GatewayError('Cannot reach the payment service. Try again shortly.')


def public_key():
    """The Key ID, which the checkout in the browser needs. The Key Secret never leaves the server."""
    return _keys()[0]


def create_order(amount, receipt, notes):
    """A Razorpay order for `amount` rupees (sent in paise). Returns its details; `id` is what the checkout opens with."""
    order = _call('POST', '/orders', {'amount': int(round(amount * 100)), 'currency': 'INR', 'receipt': receipt[:40], 'notes': notes})
    if not isinstance(order, dict) or not order.get('id'):
        raise GatewayError('The payment service gave an unexpected answer.')
    return order


def _id(value, prefix):
    if not isinstance(value, str) or not re.match(r'^' + prefix + r'_[A-Za-z0-9]{6,40}$', value):
        raise GatewayError('Unknown payment.')
    return value


def fetch_order(order_id):
    return _call('GET', '/orders/' + _id(order_id, 'order'))


def fetch_payment(payment_id):
    return _call('GET', '/payments/' + _id(payment_id, 'pay'))


def capture_payment(payment_id, amount_paise):
    return _call('POST', '/payments/' + _id(payment_id, 'pay') + '/capture', {'amount': int(amount_paise), 'currency': 'INR'})


def verify_checkout_signature(order_id, payment_id, signature):
    """Razorpay signs a finished checkout as HMAC-SHA256(order_id|payment_id) with the Key Secret."""
    secret = _keys()[1]
    if not secret or not all(isinstance(v, str) and v for v in (order_id, payment_id, signature)):
        return False
    expected = hmac.new(secret.encode(), f'{order_id}|{payment_id}'.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


def verify_webhook(raw_body, signature):
    secret = os.environ.get('RAZORPAY_WEBHOOK_SECRET', '').strip()
    if not secret or not isinstance(signature, str):
        return False
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


def portal(owner, return_url):
    raise NotConfigured('Razorpay has no customer billing page; payments are listed on the Account page.')
