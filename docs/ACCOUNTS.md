# Customer accounts (email and Google sign-in)

With the settings below, each customer signs in with email or Google and gets a private, separate tournament.
Without them the desk keeps its single organizer password.

## 1. Create a Supabase project
At https://supabase.com create a project (choose a region near your server, e.g. Singapore).

## 2. Set the addresses
Authentication → URL Configuration:
- **Site URL**: your desk's address, e.g. `https://your-desk.onrender.com`
- **Redirect URLs**: add that address followed by `/**`

Authentication → Providers → Email: keep **Confirm email** on.
Authentication → Policies (password): set the minimum length to 10.

## 3. Google sign-in
1. In Google Cloud Console create an OAuth client ID (type: Web application).
2. Add the **Callback URL** shown in Supabase under Authentication → Providers → Google as an authorised redirect URI.
3. Paste the client ID and secret into that Supabase provider and enable it.

To hide the Google button until this is done, set `GOOGLE_SIGN_IN=0`.

## 4. Environment variables on your host
| Name | Value |
|---|---|
| `SUPABASE_URL` | Project Settings → API → Project URL |
| `SUPABASE_ANON_KEY` | Project Settings → API → anon / publishable key |
| `DATABASE_URL` | Connect → **Session pooler** connection string, with your database password |
| `PUBLIC_URL` | your desk's address (not needed on Render) |
| `TRUST_PROXY` | `1` behind a host's proxy (not used on Railway, which sends the visitor's address in `X-Real-IP`) |

`DATABASE_URL` keeps accounts' tournaments in Supabase, so redeploys no longer erase them. Without it they are saved
as files on the server and need a persistent disk.

## Before charging customers
- Supabase's built-in email sender is only for testing and allows very few messages an hour. Add your own SMTP
  provider under Authentication → Emails.
- The screens and graphics still carry the FFK Prasanth name and artwork.
- There is no billing yet: every confirmed account has full access.
- Screenshot reading needs real processor power; a free server is far too slow for paying customers.

## Privacy, terms and account deletion

`/privacy.html`, `/terms.html`, `/refunds.html` (cancellation and refunds) and `/contact.html` are drafts: have them checked for your
country before charging anyone. Razorpay asks for the refund and contact pages when it activates an account. Set
`CONTACT_EMAIL` to show your support address on them, and `BUSINESS_NAME`, `CONTACT_PHONE` and `CONTACT_ADDRESS` to fill the
rest of the contact card (rows left empty stay hidden). Edit the refund rules in `public/refunds.html` to match how you want to treat refunds. Customers delete their own account under **Account**; with
`DATABASE_URL` set this removes their Supabase login too.

## Two designs

Everyone sees the general War Desk design. The FFK Prasanth design (artwork, colours, links, exports, stream screens) appears only for the owner account, recognised by its confirmed email. To give another address the FFK design, set `FFK_OWNER_SHA256` to the SHA-256 of that email in lower case. Without accounts (password mode), set `BRAND=ffk`.

## Profile, plans and subscriptions

The Account page (sidebar chip, or "Account" in the phone menu) has Profile, Plan & billing, Usage, Security and Data & privacy.

- Plans, prices and limits are edited in one place: `ffk_core/plans.py`. Pro costs ₹500 for 15 days, ₹700 for 30 days or ₹4,745 for a year (₹13 a day) (one payment each); Free is the other plan.
- Free accounts can save 2 matches a calendar month (India time). `POST /api/state` answers 402 to a save that adds more; editing teams, deleting and restoring a backup always work. The count is kept in the `match_usage` setting, apart from the tournament, so deleting matches does not reset it, except within 10 minutes of saving. The owner account, paid plans and password mode are not limited. `ENFORCE_LIMITS = False` in `plans.py` switches it off.
- The 1-template limit is stated but not enforced: templates live in the customer's browser.
- Payments are not connected. `ffk_core/billing.py` is the single place to plug a provider in (checkout, billing portal, webhook). Until `billing.ready()` is true, "Choose Pro" only saves the choice (`plan_interest` in the account's settings) and nobody is charged.
- The subscription record (`subscription` setting) is written only by billing; the owner's FFK account shows as Studio, complimentary.
- API: `GET /api/account`, `POST /api/account/profile | subscribe | billing-portal | signout-all`.

## Paying by UPI (no payment provider, no fee)

Set two variables on the server to switch it on:

- `UPI_ID`: your own UPI ID, for example `yourname@bank`. Customers pay it; it is shown on their payment screen.
- `UPI_NAME`: the name shown in their payment app (default "War Desk").

How it works:

1. A customer taps **Choose Pro**. The payment screen shows the amount, a QR code (computers) or an **Open my UPI app** button (phones), and your UPI ID.
2. They pay, then enter the UPI reference (UTR) from their app and press **I have paid**. It is saved as *waiting* in their account.
3. You (the FFK owner account) open **Account → Payments**, check the amount and reference in your bank app, and press **Approve** or **Reject**.
4. Approving switches their plan on for the days they paid for. Paying again before the end adds on to the days left. When the days run out the account goes back to Free (status "Ended").

Notes: a reference used more than once is flagged on the Payments page; each customer can have 3 payments waiting at most; the QR needs the `segno` package (in both requirements files). Without `UPI_ID` the old "save my choice" behaviour stays. Only the owner account sees Payments.

## Paying with Razorpay Standard Checkout (the plan switches on by itself)

Set these on the server (Railway → Variables, or a local `.env` file, which git ignores). Never put them in the code or in chat:

- `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`: Razorpay Dashboard → Account & Settings → API keys. Use the **test** keys (`rzp_test_…`) first, then swap in the live ones.
- `RAZORPAY_WEBHOOK_SECRET` (recommended): a secret you choose. In Razorpay → Settings → Webhooks add `https://YOUR-DOMAIN/api/billing/webhook`, tick **order.paid** and **payment.captured**, and use the same secret there. It switches the plan on even if the customer closes the page before the payment finishes.

How it works:

1. **Choose Pro** calls `POST /api/billing/create-order`. The server decides the amount from the plan, makes a Razorpay order and returns the order id and the public Key ID (never the secret).
2. Razorpay's payment window opens on our page (`checkout.js`, loaded only when needed). The customer pays by UPI, card or netbanking.
3. The window returns `razorpay_payment_id`, `razorpay_order_id` and `razorpay_signature`, which go to `POST /api/billing/verify-payment`. The server checks the signature (HMAC-SHA256 of `order_id|payment_id` with the Key Secret) and the order belongs to that account, then asks Razorpay whether the order is paid and for how much (capturing an authorized payment if needed). Only then is the plan switched on, once, for the paid days. A wrong or missing signature changes nothing.
4. Paying again before the end adds on to the days left. When the days run out the account goes back to Free.

The Content-Security-Policy allows `checkout.razorpay.com`, `api.razorpay.com` and `lumberjack.razorpay.com`. To test: use test keys, press Choose Pro, and pay with Razorpay's test UPI id `success@razorpay` or a test card from Razorpay's docs.

If Razorpay keys are removed, Choose Pro falls back to the manual UPI flow (`UPI_ID`) when that is set.

**Try a real payment cheaply (owner only).** On your owner account, Account → Plan & billing shows "Try a real payment" with three buttons: Test 15 days, Test 30 days and Test 1 year. Each pays ₹10 (`TEST_AMOUNT` in `ffk_core/plans.py`) through the normal Razorpay flow and switches on the same Pro days as a full payment, so you can test everything end to end for a few rupees. Only the owner account can use it; the server refuses it for anyone else. A real payment shows on the owner account as Active until it ends, then it goes back to complimentary.
