import Link from 'next/link'
import { getDb, isDbConfigured } from '@/lib/db'
import { DEMO_ITEM, readConfig } from '@/lib/env'
import { money, REPO_URL } from '@/lib/format'
import { randomToken } from '@/lib/crypto'
import { SCENARIOS } from '@/lib/lab'
import { ActivityPanel, INVARIANT_CHECKS, type Activity } from './activity'
import { SubmitForm } from './submit-form'

const ERRORS: Record<string, string> = {
  not_configured: 'The database is not configured on this deployment yet.',
  paystack_off: 'Paystack test mode is not configured on this deployment yet. The simulator still works.',
  rate_limited: 'Too many checkouts from your connection in the last minute. Wait a minute, then try again.',
  idempotency_key_reused: 'That form was already used for a different purchase. The page has a fresh form now.',
  invalid_idempotency_key: 'The form was missing its idempotency key. Try again with this fresh form.',
  checkout_failed: 'The payment provider could not start the checkout. Nothing was charged. Try again.',
}

const STEPS: Array<[string, string]> = [
  ['One key per form', 'The checkout form carries an idempotency key, so a double click returns the same order.'],
  [
    'Signed and stored first',
    'The webhook is checked with HMAC-SHA512 over the raw body and a signed timestamp, then stored before anything else.',
  ],
  ['Ask, never trust', 'The server asks Paystack directly what was paid. The webhook body is never trusted on its own.'],
  ['Credited once', 'One database function writes a balanced double-entry capture. A UNIQUE constraint lets it succeed once.'],
  ['Nothing lost', 'A daily reconciler checks every pending order with the provider, in case a webhook never arrived.'],
]

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams
  const config = readConfig()
  const dbReady = isDbConfigured()
  const activity = dbReady ? await getDb().rpc<Activity>('recent_activity', { p_limit: 6 }).catch(() => null) : null
  // One key per rendered form: a double submit or a browser resend repeats the same request.
  const idempotencyKey = randomToken(18)
  const price = money(DEMO_ITEM.amount, config.currency)

  return (
    <>
      <div className="hero">
        <div>
          <ul className="eyebrow" aria-label="Highlights">
            <li>Paystack test mode</li>
            <li>No real money moves</li>
          </ul>
          <h1>Payments that never double-charge</h1>
          <p className="lead">
            A Paystack checkout built the way production payment systems need to be: signed webhooks, server-side
            verification, idempotency keys and an append-only double-entry ledger. A chaos lab then attacks it with
            duplicate, forged, replayed and racing webhooks.
          </p>
          <dl className="facts">
            <div>
              <dt>Attacks in the chaos lab</dt>
              <dd>{SCENARIOS.length}</dd>
            </div>
            <div>
              <dt>Ledger invariants checked</dt>
              <dd>{INVARIANT_CHECKS.length}</dd>
            </div>
            <div>
              <dt>Captures per order</dt>
              <dd>At most 1</dd>
            </div>
          </dl>
          <div className="actions">
            <Link className="button secondary" href="/lab">
              Open the chaos lab
            </Link>
            <a className="button secondary" href={REPO_URL} rel="noopener noreferrer">
              Read the source code
            </a>
          </div>
        </div>

        <section className="card checkout" aria-labelledby="buy-heading">
          <div className="card-head">
            <h2 id="buy-heading">Try a payment</h2>
            {dbReady ? <span className="badge ok">Checkout open</span> : <span className="badge idle">Checkout paused</span>}
          </div>

          {error && ERRORS[error] ? (
            <div className="notice error" role="alert">
              <p>{ERRORS[error]}</p>
            </div>
          ) : null}

          <dl className="line-items">
            <div>
              <dt>{DEMO_ITEM.name}</dt>
              <dd>{price}</dd>
            </div>
            <div className="total">
              <dt>Total</dt>
              <dd>{price}</dd>
            </div>
          </dl>

          {dbReady ? (
            <>
              <div className="stack">
                <SubmitForm
                  action="/api/checkout"
                  fields={{ idempotency_key: idempotencyKey, provider: 'simulator' }}
                  label={`Pay ${price} with the simulator`}
                  pendingLabel="Starting checkout"
                />
                {config.paystack.enabled ? (
                  <SubmitForm
                    action="/api/checkout"
                    fields={{ idempotency_key: `${idempotencyKey}p`, provider: 'paystack' }}
                    label="Pay with Paystack test mode"
                    pendingLabel="Opening Paystack"
                    variant="secondary"
                  />
                ) : null}
              </div>
              <p className="muted small after-stack">
                The simulator needs no account and behaves like Paystack: it sends you back here and posts a signed
                webhook to the server at the same time.
              </p>
              {config.paystack.enabled ? (
                <div className="test-details">
                  <h3>Paystack test details</h3>
                  <dl>
                    <dt>Card</dt>
                    <dd>4084 0840 8408 4081</dd>
                    <dt>CVV</dt>
                    <dd>408</dd>
                    <dt>Expiry</dt>
                    <dd>12/27</dd>
                    <dt>M-Pesa</dt>
                    <dd>+254 710 000 000</dd>
                  </dl>
                </div>
              ) : null}
            </>
          ) : (
            <div className="paused">
              <h3>Checkout is paused on this deployment</h3>
              <p>
                Payments switch on once the database key is added to the hosting settings. Until then you can read how
                a payment gets credited below, or see the same flows pass in the automated tests.
              </p>
              <p>
                <a href={`${REPO_URL}/actions`} rel="noopener noreferrer">
                  See the test runs on GitHub
                </a>
              </p>
            </div>
          )}
        </section>
      </div>

      <section className="section" aria-labelledby="how-heading">
        <div className="section-head">
          <h2 id="how-heading">How a payment gets credited</h2>
          <p>Three paths can credit a payment: the webhook, the redirect back and the reconciler. All five steps make sure only one of them ever does.</p>
        </div>
        <ol className="steps">
          {STEPS.map(([title, body]) => (
            <li key={title}>
              <h3>{title}</h3>
              <p>{body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className="section" aria-labelledby="attacks-heading">
        <div className="section-head">
          <h2 id="attacks-heading">What the chaos lab throws at it</h2>
          <p>Each attack runs live against the same code and database as the checkout, then checks the ledger.</p>
        </div>
        <ol className="attack-list">
          {SCENARIOS.map((s, i) => (
            <li key={s.id}>
              <span className="num" aria-hidden="true">
                {String(i + 1).padStart(2, '0')}
              </span>
              <span>{s.title}</span>
            </li>
          ))}
        </ol>
        <Link className="button" href="/lab">
          Run the chaos lab
        </Link>
      </section>

      {activity ? <ActivityPanel activity={activity} currency={config.currency} /> : null}
    </>
  )
}
