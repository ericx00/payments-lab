import { after } from 'next/server'
import { appContext } from '@/lib/context'
import { getOrder } from '@/lib/checkout'
import { isDbConfigured } from '@/lib/db'
import { readConfig } from '@/lib/env'
import { clientKey, isSameOrigin, seeOther, withinLimit } from '@/lib/http'
import { simulatorWebhookSecret } from '@/lib/providers/simulator'
import { signV1 } from '@/lib/signatures'
import { deliverSimulatorEvent, getSimTransaction, simulatorChargeEvent } from '@/lib/simulator-events'
import { processEvent } from '@/lib/webhooks'

export const runtime = 'nodejs'

/**
 * The simulated payment page posts here. Like a real provider it records the outcome, sends the
 * buyer back to our callback page, and delivers a signed webhook to us over HTTP in the background.
 * The redirect and the webhook therefore race each other, exactly as they do with Paystack.
 */
export async function POST(request: Request, { params }: { params: Promise<{ reference: string }> }) {
  const { reference } = await params
  if (!isSameOrigin(request)) return new Response('Cross-site request refused', { status: 403 })
  if (!isDbConfigured() || !/^[A-Za-z0-9.=-]{6,100}$/.test(reference)) return seeOther(request, '/')

  const ctx = appContext()
  if (!(await withinLimit(ctx.db, `sim:${clientKey(request)}`, 20, 60))) return seeOther(request, '/?error=rate_limited')

  const existing = await getOrder(ctx, reference)
  if (!existing || existing.order.provider !== 'simulator') return seeOther(request, '/')

  const form = await request.formData().catch(() => null)
  const decision = form?.get('decision') === 'approve' ? 'success' : 'failed'
  await ctx.db.rpc('sim_set_status', { p_reference: reference, p_status: decision })

  if (decision === 'success') {
    const row = await getSimTransaction(ctx.db, reference)
    if (row) {
      const secret = simulatorWebhookSecret()
      const body = simulatorChargeEvent(row)
      const target = `${readConfig().siteUrl ?? new URL(request.url).origin}/api/webhooks/simulator`
      after(async () => {
        try {
          const res = await fetch(target, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Paystack-Signature': signV1(body, secret, Math.floor(Date.now() / 1000), 'sim_key') },
            body,
            signal: AbortSignal.timeout(8_000),
          })
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
        } catch {
          // If our own endpoint cannot be reached (for example behind deployment protection),
          // hand the same signed delivery to the same code in-process instead.
          const d = await deliverSimulatorEvent(ctx, secret, body)
          if (d.httpStatus === 200) await processEvent(ctx, d.eventId)
        }
      })
    }
  }
  return seeOther(request, `/orders/${encodeURIComponent(reference)}`)
}
