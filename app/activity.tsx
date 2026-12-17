import { money, when } from '@/lib/format'
import { StatusBadge } from './status-badge'

export interface Activity {
  orders: Array<{ reference: string; provider: string; amount: number; currency: string; status: string; created_at: string }>
  events: Array<{
    id: number
    provider: string
    event_type: string
    reference: string | null
    status: string
    outcome: string | null
    attempts: number
    duplicate_deliveries: number
    received_at: string
  }>
  last_reconcile: { started_at: string; summary: Record<string, unknown> | null } | null
  invariants: Record<string, number>
}

export const INVARIANT_CHECKS: Array<[string, string]> = [
  ['unbalanced_journals', 'Unbalanced journals'],
  ['orders_captured_twice', 'Orders captured twice'],
  ['paid_without_capture', 'Paid without a capture'],
  ['capture_without_paid', 'Capture on an unpaid order'],
  ['capture_amount_mismatch', 'Capture amount mismatch'],
]

export function ActivityPanel({ activity, currency }: { activity: Activity; currency: string }) {
  const inv = activity.invariants
  const broken = INVARIANT_CHECKS.filter(([k]) => Number(inv[k]) !== 0)
  return (
    <section className="section" aria-labelledby="ledger-heading">
      <div className="section-head">
        <h2 id="ledger-heading">Live ledger</h2>
        <p>Real numbers from the database for checkouts on this site. Chaos lab runs are kept apart.</p>
      </div>
      <dl className="stats">
        <div>
          <dt>Orders</dt>
          <dd>{inv.orders ?? 0}</dd>
        </div>
        <div>
          <dt>Paid</dt>
          <dd>{inv.paid_orders ?? 0}</dd>
        </div>
        <div>
          <dt>Captures in ledger</dt>
          <dd>{inv.captures ?? 0}</dd>
        </div>
        <div>
          <dt>Revenue (test)</dt>
          <dd>{money(Number(inv.revenue ?? 0), currency)}</dd>
        </div>
      </dl>
      <div className={broken.length === 0 ? 'notice ok' : 'notice error'}>
        <p>
          <strong>
            {broken.length === 0
              ? `All ${INVARIANT_CHECKS.length} ledger invariants hold.`
              : `Invariant broken: ${broken.map(([, label]) => label).join(', ')}.`}
          </strong>
        </p>
        <p className="small">
          Every journal balances to zero, no order is captured twice, and paid status always matches the ledger.
        </p>
      </div>

      <div className="grid grid-2">
        <div className="card table-wrap">
          <table>
            <caption>Latest orders</caption>
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Via</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {activity.orders.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    No orders yet. Start one with the Pay button above.
                  </td>
                </tr>
              ) : (
                activity.orders.map((o) => (
                  <tr key={o.reference}>
                    <td>
                      <a className="mono" href={`/orders/${encodeURIComponent(o.reference)}`}>
                        {o.reference}
                      </a>
                    </td>
                    <td>{o.provider === 'paystack' ? 'Paystack' : 'Simulator'}</td>
                    <td>
                      <StatusBadge status={o.status} />
                    </td>
                    <td className="num">{money(Number(o.amount), o.currency)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="card table-wrap">
          <table>
            <caption>Latest webhooks</caption>
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Tries
                </th>
                <th scope="col" className="num">
                  Duplicates
                </th>
              </tr>
            </thead>
            <tbody>
              {activity.events.length === 0 ? (
                <tr>
                  <td colSpan={4} className="muted">
                    No webhooks received yet.
                  </td>
                </tr>
              ) : (
                activity.events.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <span className="mono">{e.event_type}</span>
                      <br />
                      <span className="muted">{e.outcome ?? 'waiting to be processed'}</span>
                    </td>
                    <td>
                      <StatusBadge status={e.status} />
                    </td>
                    <td className="num">{e.attempts}</td>
                    <td className="num">{e.duplicate_deliveries}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      <p className="muted small after-stack">
        Last reconciliation: {activity.last_reconcile ? when(activity.last_reconcile.started_at) : 'not run yet'}. It runs
        daily and checks every order still pending with the provider directly.
      </p>
    </section>
  )
}
