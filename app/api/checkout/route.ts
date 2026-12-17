import { appContext } from '@/lib/context'
import { startCheckout } from '@/lib/checkout'
import { isDbConfigured } from '@/lib/db'
import { readConfig } from '@/lib/env'
import { clientKey, isSameOrigin, seeOther, withinLimit } from '@/lib/http'

export const runtime = 'nodejs'

/**
 * A plain HTML form posts here, so checkout works without JavaScript. The idempotency key is
 * rendered into the form by the server, which makes a double submit or a resend the same request.
 */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) return new Response('Cross-site request refused', { status: 403 })
  if (!isDbConfigured()) return seeOther(request, '/?error=not_configured')

  const form = await request.formData().catch(() => null)
  const idempotencyKey = String(form?.get('idempotency_key') ?? '')
  const provider = form?.get('provider') === 'paystack' ? 'paystack' : 'simulator'
  const config = readConfig()
  if (provider === 'paystack' && !config.paystack.enabled) return seeOther(request, '/?error=paystack_off')

  const ctx = appContext()
  const ip = clientKey(request)
  const allowed =
    (await withinLimit(ctx.db, `checkout:${ip}`, 10, 60)) && (await withinLimit(ctx.db, 'checkout:all', 300, 3600))
  if (!allowed) return seeOther(request, '/?error=rate_limited')

  try {
    const result = await startCheckout(ctx, {
      idempotencyKey,
      provider,
      currency: config.currency,
      callbackUrlFor: (reference) => `${config.siteUrl ?? new URL(request.url).origin}/orders/${reference}`,
    })
    if (!result.ok) return seeOther(request, `/?error=${result.error}`)
    return new Response(null, { status: 303, headers: { Location: result.authorizationUrl } })
  } catch (err) {
    console.error('checkout failed', err instanceof Error ? err.message : err)
    return seeOther(request, '/?error=checkout_failed')
  }
}
