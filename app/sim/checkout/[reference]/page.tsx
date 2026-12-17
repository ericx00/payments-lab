import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { appContext } from '@/lib/context'
import { getOrder } from '@/lib/checkout'
import { isDbConfigured } from '@/lib/db'
import { money } from '@/lib/format'

export const metadata: Metadata = { title: 'Simulated payment page', robots: { index: false } }

export default async function SimCheckout({ params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params
  if (!isDbConfigured() || !/^[A-Za-z0-9.=-]{6,100}$/.test(reference)) notFound()
  const details = await getOrder(appContext(), reference)
  if (!details || details.order.provider !== 'simulator' || details.order.lab_run_id) notFound()
  const { order } = details
  const action = `/api/sim/${encodeURIComponent(order.reference)}`

  return (
    <>
      <div className="sim-banner" role="note">
        <strong>Simulated payment page.</strong> This stands in for Paystack&apos;s hosted checkout. No card details
        are asked for and no money moves.
      </div>
      <h1>Pay {money(Number(order.amount), order.currency)}</h1>
      <p className="lead">
        Order <span className="mono">{order.reference}</span>
      </p>
      {order.status !== 'pending' ? (
        <p className="notice">
          This order is already {order.status}. <a href={`/orders/${encodeURIComponent(order.reference)}`}>View the order</a>
        </p>
      ) : (
        <div className="actions">
          <form method="post" action={action}>
            <input type="hidden" name="decision" value="approve" />
            <button className="button" type="submit">
              Approve payment
            </button>
          </form>
          <form method="post" action={action}>
            <input type="hidden" name="decision" value="decline" />
            <button className="button danger" type="submit">
              Decline payment
            </button>
          </form>
        </div>
      )}
      <p className="muted">
        Approving sends you back to the shop and, at the same time, posts a signed charge.success webhook to the
        server. Both try to credit the order; the ledger lets exactly one of them do it.
      </p>
    </>
  )
}
