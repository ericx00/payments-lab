import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { appContext } from '@/lib/context'
import { getOrder } from '@/lib/checkout'
import { isDbConfigured } from '@/lib/db'
import { money } from '@/lib/format'
import { SubmitForm } from '../../../submit-form'

export const metadata: Metadata = { title: 'Simulated payment page', robots: { index: false } }

export default async function SimCheckout({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params
  if (!isDbConfigured() || !/^[A-Za-z0-9.=-]{6,100}$/.test(reference)) notFound()
  const details = await getOrder(appContext(), reference)
  if (!details || details.order.provider !== 'simulator' || details.order.lab_run_id) notFound()
  const { order } = details
  const action = `/api/sim/${encodeURIComponent(order.reference)}`

  return (
    <div className="hosted">
      <div className="sim-banner" role="note">
        <p>
          <strong>Simulated payment page.</strong> This stands in for Paystack&apos;s hosted checkout. No card details
          are asked for and no money moves.
        </p>
      </div>
      <section className="card" aria-labelledby="pay-heading">
        <h1 id="pay-heading">Pay {money(Number(order.amount), order.currency)}</h1>
        <dl className="line-items">
          <div>
            <dt>Order</dt>
            <dd className="mono">{order.reference}</dd>
          </div>
          <div className="total">
            <dt>Amount</dt>
            <dd>{money(Number(order.amount), order.currency)}</dd>
          </div>
        </dl>
        {order.status !== 'pending' ? (
          <div className="notice">
            <p>
              This order is already {order.status}.{' '}
              <a href={`/orders/${encodeURIComponent(order.reference)}`}>View the order</a>
            </p>
          </div>
        ) : (
          <div className="stack">
            <SubmitForm action={action} fields={{ decision: 'approve' }} label="Approve payment" pendingLabel="Approving" />
            <SubmitForm
              action={action}
              fields={{ decision: 'decline' }}
              label="Decline payment"
              pendingLabel="Declining"
              variant="danger"
            />
          </div>
        )}
        <p className="muted small after-stack">
          Approving sends you back to the shop and, at the same time, posts a signed charge.success webhook to the
          server. Both try to credit the order, and the ledger lets exactly one of them do it.
        </p>
      </section>
    </div>
  )
}
