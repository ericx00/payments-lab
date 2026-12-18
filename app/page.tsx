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
  const idempotencyKey = randomToken(18)
  const price = money(DEMO_ITEM.amount, config.currency)

  return (
    <div className="lab-bench">
      {/* Station 1: Experiment Controls */}
      <div className="lab-station lab-station--checkout">
        <div className="station-label">
          <span className="station-num">01</span>
          <span>Experiment: Live Checkout</span>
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
                The simulator needs no account and behaves like Paystack.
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
                Payments switch on once the database key is added to the hosting settings.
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

      {/* Station 2: Safety Protocol */}
      <div className="lab-station lab-station--protocol">
        <div className="station-label">
          <span className="station-num">02</span>
          <span>Protocol: Payment Safety Chain</span>
        </div>
        <div className="protocol-pipeline">
          {STEPS.map(([title, body], i) => (
            <div key={title} className="protocol-step">
              <div className="step-connector" aria-hidden="true">
                <span className="step-node">{i + 1}</span>
                {i < STEPS.length - 1 && <span className="step-line" />}
              </div>
              <div className="step-content">
                <h3>{title}</h3>
                <p>{body}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Station 3: Chaos Lab */}
      <div className="lab-station lab-station--chaos">
        <div className="station-label">
          <span className="station-num">03</span>
          <span>Stress Test: Chaos Lab</span>
        </div>
        <div className="chaos-specimens">
          <div className="specimens-header">
            <h2>What the chaos lab throws at it</h2>
            <p>Each attack runs live against the same code and database as the checkout.</p>
          </div>
          <div className="specimen-grid">
            {SCENARIOS.map((s, i) => (
              <div key={s.id} className="specimen">
                <span className="specimen-id" aria-hidden="true">
                  {String(i + 1).padStart(2, '0')}
                </span>
                <span className="specimen-title">{s.title}</span>
              </div>
            ))}
          </div>
          <Link className="button" href="/lab">
            Run the chaos lab
          </Link>
        </div>
      </div>

      {/* Station 4: Observation — activity feed */}
      <div className="lab-station lab-station--observe">
        <div className="station-label">
          <span className="station-num">04</span>
          <span>Observation: Invariants &amp; Activity</span>
        </div>
        <div className="observation-panel">
          <div className="invariant-checklist">
            <h2>Ledger invariants</h2>
            <ul>
              {INVARIANT_CHECKS.map(([k, label]) => (
                <li key={k}>{label}</li>
              ))}
            </ul>
          </div>
          {activity ? <ActivityPanel activity={activity} currency={config.currency} /> : null}
        </div>
      </div>

      <div className="lab-footer">
        <a className="button secondary" href={REPO_URL} rel="noopener noreferrer">
          Read the source code
        </a>
      </div>
    </div>
  )
}
