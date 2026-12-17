import { money, when } from '@/lib/format'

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

const CHECKS: Array<[string, string]> = [
  ['unbalanced_journals', 'Unbalanced journals'],
  ['orders_captured_twice', 'Orders captured twice'],
  ['paid_without_capture', 'Paid without a capture'],
  ['capture_without_paid', 'Capture on an unpaid order'],
  ['capture_amount_mismatch', 'Capture amount mismatch'],
]

export function ActivityPanel({ activity, currency }: { activity: Activity; currency: string }) {
  const inv = activity.invariants
  const broken = CHECKS.filter(([k]) => Number(inv[k]) !== 0)
  return (
    <section aria-labelledby="ledger-heading">
      <h2 id="ledger-heading">Live ledger</h2>
      <p className="muted">Real numbers from the database, for checkouts on this site (chaos-lab runs are kept apart).</p>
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
      <p>
        {broken.length === 0 ? (
          <span className="pass">All 5 ledger invariants hold.</span>
        ) : (
          <span className="fail">Invariant broken: {broken.map(([, label]) => label).join(', ')}.</span>
        )}{' '}
        <span className="muted">
          Every journal balances to zero, no order is captured twice, and paid status always matches the ledger.
        </span>
      </p>

      <div className="grid grid-2">
        <div className="table-wrap">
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
                    No orders yet. Start one above.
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
                      <span className={`status status-${o.status}`}>{o.status}</span>
                    </td>
                    <td className="num">{money(Number(o.amount), o.currency)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        <div className="table-wrap">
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
                      <span className={`status status-${e.status}`}>{e.status}</span>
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
      <p className="muted">
        Last reconciliation: {activity.last_reconcile ? when(activity.last_reconcile.started_at) : 'not run yet'}. It runs
        daily and checks every order still pending with the provider directly.
      </p>
    </section>
  )
}
