# Payments Lab: payments that never double-charge

[![CI](https://github.com/ericx00/payments-lab/actions/workflows/ci.yml/badge.svg)](https://github.com/ericx00/payments-lab/actions/workflows/ci.yml)

**Live demo:** https://payments-lab-five.vercel.app (Paystack test mode, no real money moves)

A Paystack checkout built the way a production payment system has to be, plus a chaos lab that attacks it live. Click "Run all scenarios" on the demo and watch nine real failure modes (duplicate, forged, replayed and racing webhooks, a provider outage, a short payment) hit the same code and database as the checkout, with the ledger checked at the end.

## The problem

Taking a payment is easy. Crediting it **exactly once** is not:

- Paystack retries webhooks (hourly for 10 hours in test mode, more in live) and can deliver the same event more than once.
- The browser redirect and the webhook arrive at the same time and both want to mark the order paid.
- Anyone can POST to a public webhook URL, and a captured genuine request can be replayed later.
- Serverless functions run many copies at once, so "check, then insert" in application code races.
- Webhooks get lost (endpoint down longer than the retry window, wrong URL configured).

Each of these, done wrong, is a double charge, a free order, or money nobody can account for.

## How it works

```mermaid
flowchart LR
  B[Browser] -- "POST /api/checkout<br/>idempotency key" --> A[Next.js on Vercel]
  A -- "initialize" --> P[Paystack]
  B -- "pays on hosted page" --> P
  P -- "redirect to /orders/ref" --> A
  P -- "signed webhook" --> W["/api/webhooks/paystack"]
  W -- "verify signature, store, 200" --> I[(webhook inbox)]
  I -- "after() / retry worker" --> V{"verify with<br/>Paystack API"}
  A -- "callback verify" --> V
  C["Daily cron<br/>reconciler"] --> V
  V -- "apply_capture()" --> L[(append-only<br/>double-entry ledger)]
```

All three paths that can credit money (webhook, redirect, reconciler) end in the same Postgres function, `apply_capture`, so whichever arrives first wins and the others are no-ops.

```mermaid
sequenceDiagram
  participant Buyer
  participant App as Next.js
  participant DB as Postgres (Supabase)
  participant PS as Paystack
  Buyer->>App: POST /api/checkout (idempotency key from the form)
  App->>DB: create_order (UNIQUE idempotency_key)
  App->>PS: POST /transaction/initialize
  App-->>Buyer: 303 to checkout.paystack.com
  Buyer->>PS: pays with a test card
  par redirect
    PS-->>Buyer: 302 to /orders/{reference}
    Buyer->>App: GET /orders/{reference}
    App->>PS: GET /transaction/verify/{reference}
    App->>DB: apply_capture(source = callback)
  and webhook
    PS->>App: POST /api/webhooks/paystack (Paystack-Signature)
    App->>App: HMAC-SHA512 over t.rawBody, timestamp within 5 min
    App->>DB: record_webhook_event (UNIQUE event + transaction id)
    App-->>PS: 200 OK
    App->>PS: GET /transaction/verify/{reference}
    App->>DB: apply_capture(source = webhook)
  end
  Note over DB: Row lock + UNIQUE(order_id, kind):<br/>exactly one capture, the other returns already_applied
```

## Webhook verification

Implemented in [`lib/signatures.ts`](lib/signatures.ts), from Paystack's current documentation:

- **Current scheme**, header `Paystack-Signature: t=<unix>,v1=<key id>:<hex>`. The signature is HMAC-SHA512 of `"<t>.<raw body>"` with the `whsec_` webhook signing secret. Deliveries more than 5 minutes from the server clock are refused, which stops replays. During secret rotation Paystack sends two `v1` values; either may match.
- **Legacy scheme**, header `x-paystack-signature`: HMAC-SHA512 of the raw body with the secret API key. No timestamp, so it can be replayed. It is accepted **only** when no webhook signing secret is configured. Once one is, a delivery carrying only the legacy header is refused, so an attacker cannot downgrade.
- The HMAC is computed over the **exact bytes received**, before any JSON parsing, and compared in constant time (`crypto.timingSafeEqual`).
- Bad signatures get `401` and are never stored. Bodies over 64 KB are refused.
- The webhook body is treated as a hint only. Before crediting, the server calls `GET /transaction/verify/:reference` and uses Paystack's own amount, currency and status. A validly signed "success" for a charge Paystack still shows as pending credits nothing.

## Exactly once, in layers

| Layer | Mechanism | Where |
| --- | --- | --- |
| Checkout | Server-rendered idempotency key in the form. Same key and same request returns the same order and payment page; same key for a different request is refused (Stripe's semantics). | `create_order`, `lib/checkout.ts` |
| Webhook inbox | `UNIQUE(provider, event + transaction id)`. Paystack's re-signed retries dedupe because the key ignores the signature. Duplicates are counted, not dropped silently. | `record_webhook_event` |
| Processing | A lease (`locked_until`) so one worker holds an event; failures retry with exponential backoff (1 min doubling to 6 h) and park as `dead` after 8 tries. | `claim_webhook_event`, `complete_webhook_event` |
| Ledger | `SELECT ... FOR UPDATE` on the order, then `UNIQUE(order_id, kind)` on the journal as a second line of defence. | `apply_capture` |
| Safety net | Daily Vercel cron re-verifies every order still pending after 10 minutes and drains due retries. | `lib/reconcile.ts` |

The ledger is double-entry (every capture debits `provider_clearing` and credits `revenue`, summing to zero) and append-only: triggers reject `UPDATE`, `DELETE` and `TRUNCATE`. The one narrow exception lets a daily job delete chaos-lab rows older than a day, so the public lab cannot grow the free database forever; real entries stay untouchable even with that switch on (there is a test for it).

Five invariants are checked by `ledger_invariants()` after every lab run and every reconciliation, and shown live on the home page: no unbalanced journal, no order captured twice, no paid order without a capture, no capture on an unpaid order, and no capture whose amount differs from its order.

## The chaos lab

`/lab` runs these against the real database, each in its own isolated set of orders:

| Scenario | What it throws | Expected result |
| --- | --- | --- |
| Five clicks on Pay | 5 concurrent checkouts with one key, then the key reused for a different amount | 1 order, 1 payment page, reuse refused |
| Same webhook, ten times at once | 10 identical deliveries in parallel, then 10 workers in parallel | 10 × 200, stored once, captured once, 9 duplicates counted |
| Retries with fresh signatures | Same event re-signed at three timestamps | All accepted, stored once, captured once |
| Forged and tampered webhooks | Edited body, wrong secret, no signature | 401 each, nothing stored or credited |
| Replay of an old webhook | Genuine delivery signed 15 minutes ago | 401 `timestamp_out_of_tolerance` |
| Signed "paid" for an unpaid charge | Valid signature, provider says pending | Stored, not credited, kept for retry |
| Webhook and redirect race | Webhook worker, 3 redirects and the reconciler at once | Exactly one wins |
| Paid less than the price | Provider reports 1.00 for a 100.00 order | Order flagged, nothing credited |
| Provider outage | Verify API fails twice | Retried, credited once on the third try |

The lab uses a built-in **simulator** that plays Paystack's role (it signs its webhooks with the same `v1` scheme) because a real provider cannot be told to fail on demand. The simulator is also offered on the home page, so the full flow works for anyone without a Paystack account. Paystack test mode is the second button.

## Tests

```bash
docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:16
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres npm test
```

29 tests, run in CI on every push against a real Postgres 16 (no mocks for the database):

- Signature unit tests: tampering by one byte, wrong secret, replay window, moved timestamps, key rotation, the legacy downgrade.
- Paystack client tests with a mocked `fetch`: subunit amounts, refusing to redirect anywhere but `checkout.paystack.com`, retryable vs final errors.
- Integration tests that run every chaos scenario, 25 concurrent `apply_capture` calls (exactly one wins), the append-only triggers, the lab purge, and the reconciler catching a payment whose webhook never arrived.

## Security notes

- The Supabase secret key is server-only. Every table has row-level security with no policies, and every function is revoked from `anon` and `authenticated`, so the public key can reach nothing.
- **Live Paystack keys are refused at startup.** Only `sk_test_` or `rk_test_` keys switch Paystack on. A restricted test key with only the Transactions permission is enough.
- No personal data: buyers get synthetic `example.com` addresses; IPs are kept only as a keyed hash in fixed-window rate limits.
- Strict nonce-based Content Security Policy (via `proxy.ts`), `frame-ancestors 'none'`, HSTS, `nosniff`, a restrictive Permissions-Policy. Checkout and the lab check `Origin` / `Sec-Fetch-Site` against cross-site posts.
- All money logic is SQL functions with `search_path = ''`, so it cannot be hijacked by objects in other schemas.
- Optional hardening not enabled by default: allowlisting Paystack's webhook IPs (52.31.139.75, 52.49.173.169, 52.214.14.220) at the edge.

## Run it locally

```bash
npm install
createdb payments_lab && psql payments_lab -f supabase/migrations/0001_payments_lab.sql
cp .env.example .env.local   # set DATABASE_URL=postgresql://localhost/payments_lab, or the Supabase pair
npm run dev
```

With only `DATABASE_URL` set, the simulator flow and the chaos lab work end to end. To try Paystack test mode, add `PAYSTACK_SECRET_KEY` (test key) and expose the dev server with a tunnel so Paystack can reach `/api/webhooks/paystack`.

## Deploy (free tier)

1. Create a Supabase project and run `supabase/migrations/0001_payments_lab.sql`.
2. Import the repo into Vercel and set `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and optionally `PAYSTACK_SECRET_KEY`, `PAYSTACK_WEBHOOK_SECRET`, `PAYSTACK_CURRENCY` (default `KES`).
3. In the Paystack dashboard (test mode), set the webhook URL to `https://<your-app>/api/webhooks/paystack`.

Cost: $0 a month on Vercel Hobby and Supabase Free. The cron runs once a day, the Hobby limit.

## Stack

Next.js 16 (App Router, route handlers, `after()`), React 19, TypeScript, Supabase Postgres, Vitest, GitHub Actions, Vercel.

The interface is plain CSS with design tokens, light and dark themes, and WCAG 2.2 AA contrast for every colour pair. The token and contrast table is in [docs/design.md](docs/design.md).

## Not in this slice

M-Pesa Daraja (STK push) as a second provider, refunds as reversing journal entries, and a dashboard for `dead` webhook events.

## Licence

MIT
