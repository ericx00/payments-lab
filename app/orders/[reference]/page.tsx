import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { appContext } from '@/lib/context'
import { getOrder } from '@/lib/checkout'
import { isDbConfigured } from '@/lib/db'
import { money, when } from '@/lib/format'
import { withinLimit } from '@/lib/http'
import { verifyAndCapture } from '@/lib/webhooks'
import { StatusBadge } from '../../status-badge'

export const metadata: Metadata = { title: 'Order', robots: { index: false } }

const HEADLINE: Record<string, string> = {
  paid: 'Payment received',
  pending: 'Waiting for the payment to be confirmed',
  failed: 'The payment did not go through',
  abandoned: 'The payment was not completed',
  flagged: 'Held for review',
}

/**
 * Paystack sends the buyer here after checkout (the callback_url). This page is one of the three
 * paths that can credit a payment, alongside the webhook and the reconciler; all three call the
 * same verify-then-capture code, so whichever arrives first wins and the others do nothing.
 */
export default async function OrderPage({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params
  if (!isDbConfigured() || !/^[A-Za-z0-9.=-]{6,100}$/.test(reference)) notFound()

  const ctx = appContext()
  let details = await getOrder(ctx, reference)
  if (!details) notFound()

  let checkNote: string | null = null
  if (details.order.status === 'pending' && !details.order.lab_run_id) {
    // Bounded so that refreshing this page cannot hammer the provider's API.
    if (await withinLimit(ctx.db, `verify:${reference}`, 10, 60)) {
      try {
        const { outcome } = await verifyAndCapture(ctx, details.order.provider, reference, 'callback')
        if (outcome === 'not_paid_yet' || outcome === 'abandoned') checkNote = 'The provider has not confirmed this payment yet.'
      } catch {
        checkNote = 'The provider could not be reached just now. The webhook or the daily reconciler will settle it.'
      }
      details = (await getOrder(ctx, reference)) ?? details
    }
  }

  const { order, journal, events } = details
  const NEXT: Record<string, string> = {
    paid: 'The money is recorded once in the ledger below. Refreshing this page or a late webhook cannot credit it again.',
    pending: 'Nothing is recorded until the provider confirms the payment. This page asks the provider each time you load it.',
    failed: 'Nothing was charged and nothing was recorded.',
    abandoned: 'The payment page was closed before paying. Nothing was charged.',
    flagged: 'The provider reported a different amount or currency from the order, so nothing was credited.',
  }

  return (
    <>
      <p className="back">
        <Link href="/">Back to checkout</Link>
      </p>
      <div className="status-hero">
        <StatusBadge status={order.status} />
        <h1>{HEADLINE[order.status] ?? 'Order'}</h1>
        <p className="lead">
          {money(Number(order.amount), order.currency)} via{' '}
          {order.provider === 'paystack' ? 'Paystack test mode' : 'the simulator'}. Order{' '}
          <span className="mono">{order.reference}</span>.
        </p>
        {NEXT[order.status] ? <p className="prose">{NEXT[order.status]}</p> : null}
      </div>
      {order.status_reason ? (
        <div className="notice">
          <p>{order.status_reason}</p>
        </div>
      ) : null}
      {checkNote ? (
        <div className="notice info" role="status">
          <p>{checkNote}</p>
        </div>
      ) : null}
      {order.status === 'pending' ? (
        <div className="actions">
          <Link className="button" href={`/orders/${encodeURIComponent(order.reference)}`}>
            Check the payment again
          </Link>
        </div>
      ) : (
        <div className="actions">
          <Link className="button secondary" href="/">
            Make another payment
          </Link>
          <Link className="button secondary" href="/lab">
            Open the chaos lab
          </Link>
        </div>
      )}

      <div className="grid grid-2">
        <section className="card table-wrap" aria-labelledby="ledger-h">
          <h2 id="ledger-h" className="card-title">Ledger entries</h2>
          {journal.length === 0 ? (
            <p className="muted">No capture yet. Money is only recorded after the provider confirms it.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th scope="col">Credited by</th>
                  <th scope="col">Provider ID</th>
                  <th scope="col" className="num">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {journal.map((j) => (
                  <tr key={j.id}>
                    <td>{j.source}</td>
                    <td className="mono">{j.provider_txn_id}</td>
                    <td className="num">{money(Number(j.amount), j.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted small after-stack">
            Each capture is two postings that sum to zero: provider clearing is debited and revenue is credited.
          </p>
        </section>
        <section className="card table-wrap" aria-labelledby="events-h">
          <h2 id="events-h" className="card-title">Webhooks for this order</h2>
          {events.length === 0 ? (
            <p className="muted">None yet. They usually arrive within seconds.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th scope="col">Received</th>
                  <th scope="col">Status</th>
                  <th scope="col">Outcome</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id}>
                    <td>{when(e.received_at)}</td>
                    <td>
                      <StatusBadge status={e.status} />
                    </td>
                    <td>
                      {e.outcome ?? 'waiting'}
                      {e.duplicate_deliveries > 0 ? ` (${e.duplicate_deliveries} duplicate deliveries ignored)` : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  )
}
