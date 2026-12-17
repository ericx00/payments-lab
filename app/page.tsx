import Link from 'next/link'
import { getDb, isDbConfigured } from '@/lib/db'
import { DEMO_ITEM, readConfig } from '@/lib/env'
import { money } from '@/lib/format'
import { randomToken } from '@/lib/crypto'
import { ActivityPanel, type Activity } from './activity'

const ERRORS: Record<string, string> = {
  not_configured: 'The database is not configured on this deployment yet.',
  paystack_off: 'Paystack test mode is not configured on this deployment yet. The simulator still works.',
  rate_limited: 'Too many checkouts from your connection in the last minute. Try again shortly.',
  idempotency_key_reused: 'That form was already used for a different purchase. The page has a fresh form now.',
  invalid_idempotency_key: 'The form was missing its idempotency key. Try again with this fresh form.',
  checkout_failed: 'The payment provider could not start the checkout. Nothing was charged. Try again.',
}

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams
  const config = readConfig()
  const dbReady = isDbConfigured()
  const activity = dbReady ? await getDb().rpc<Activity>('recent_activity', { p_limit: 6 }).catch(() => null) : null
  // One key per rendered form: a double submit or a browser resend repeats the same request.
  const idempotencyKey = randomToken(18)

  return (
    <>
      <h1>Payments that never double-charge</h1>
      <p className="lead">
        A Paystack checkout built the way production payment systems need to be: signed webhooks, server-side
        verification, idempotency keys and an append-only double-entry ledger. Then a chaos lab attacks it with
        duplicate, forged, replayed and racing webhooks.
      </p>

      {error && ERRORS[error] ? (
        <p className="notice error" role="alert">
          {ERRORS[error]}
        </p>
      ) : null}
      {!dbReady ? <p className="notice">This deployment has no database configured yet, so checkout is switched off.</p> : null}

      <div className="grid grid-2">
        <section className="card" aria-labelledby="buy-heading">
          <h2 id="buy-heading">Try a payment</h2>
          <p>{DEMO_ITEM.name}</p>
          <p className="price">{money(DEMO_ITEM.amount, config.currency)}</p>
          <div className="actions">
            <form method="post" action="/api/checkout">
              <input type="hidden" name="idempotency_key" value={idempotencyKey} />
              <input type="hidden" name="provider" value="simulator" />
              <button className="button" type="submit" disabled={!dbReady}>
                Pay with the simulator
              </button>
            </form>
            {config.paystack.enabled ? (
              <form method="post" action="/api/checkout">
                <input type="hidden" name="idempotency_key" value={`${idempotencyKey}p`} />
                <input type="hidden" name="provider" value="paystack" />
                <button className="button secondary" type="submit" disabled={!dbReady}>
                  Pay with Paystack test mode
                </button>
              </form>
            ) : null}
          </div>
          <p className="muted">
            The simulator needs no account and behaves like Paystack: it redirects you back and sends a signed
            webhook.
            {config.paystack.enabled
              ? ' Paystack runs in test mode: use test card 4084 0840 8408 4081, CVV 408, expiry 12/27, or the M-Pesa test number +254 710 000 000. No real money moves.'
              : ' Paystack test mode is not switched on for this deployment yet.'}
          </p>
        </section>

        <section className="card" aria-labelledby="how-heading">
          <h2 id="how-heading">How a payment gets credited</h2>
          <ol className="steps">
            <li>The checkout form carries an idempotency key, so a double click returns the same order.</li>
            <li>
              Paystack&apos;s webhook is checked with HMAC-SHA512 over the raw body and a signed timestamp, then stored
              before anything else happens.
            </li>
            <li>The server asks Paystack directly what was paid. The webhook body is never trusted on its own.</li>
            <li>One database function writes a balanced double-entry capture. A UNIQUE constraint lets it succeed once.</li>
            <li>A daily reconciler catches any payment whose webhook never arrived.</li>
          </ol>
          <p>
            <Link className="button secondary" href="/lab">
              Run the chaos lab
            </Link>
          </p>
        </section>
      </div>

      {activity ? <ActivityPanel activity={activity} currency={config.currency} /> : null}
    </>
  )
}
