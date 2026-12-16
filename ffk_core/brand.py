"""Which design an account sees: the neutral War Desk, or the FFK one that belongs to its owner.

The owner is recognised by a hash of their confirmed email, so the address is not kept in the repository."""
import hashlib
import os

FFK_OWNERS = {'427515c8222362f74e4e103f8104429f8ff31255e99e06e5368a7b9cc42eadaf'}


def for_email(email):
    digest = hashlib.sha256(str(email or '').strip().lower().encode()).hexdigest()
    extra = os.environ.get('FFK_OWNER_SHA256', '').strip().lower()
    return 'ffk' if digest in FFK_OWNERS or digest == extra else 'general'


def without_accounts():
    """Password mode has no email to go by: BRAND=ffk turns the FFK design on."""
    return 'ffk' if os.environ.get('BRAND', '').strip().lower() == 'ffk' else 'general'
