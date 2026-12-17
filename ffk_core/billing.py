"""The one place payments will plug in.

Nothing is connected yet, so `ready()` is False and the Account page offers "Notify me" instead of "Subscribe".
When a payment provider is chosen (Razorpay or Stripe, say), this module is the only server code that changes:

  * checkout(owner, email, plan, interval, return_url) -> URL of the provider's hosted payment page
  * portal(owner, return_url)                          -> URL where the customer manages card, invoices and cancels
  * handle_webhook(headers, body)                      -> verifies the provider's signature, then stores the result
                                                          through `store(owner, plan, status, interval, period_end, ...)`

The customer's card number never touches this server: the provider's page collects it.
"""


class NotConfigured(Exception):
    pass


def ready():
    return False


def checkout(owner, email, plan, interval, return_url):
    raise NotConfigured('Payments are not switched on yet.')


def portal(owner, return_url):
    raise NotConfigured('Payments are not switched on yet.')
