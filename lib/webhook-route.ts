import { after } from 'next/server'
import { appContext, ProviderNotConfiguredError, webhookSecretsFor } from './context'
import { isDbConfigured } from './db'
import { json } from './http'
import type { ProviderName } from './providers/types'
import { MAX_WEBHOOK_BYTES, processEvent, receiveDelivery } from './webhooks'

/** Shared handler for /api/webhooks/paystack and /api/webhooks/simulator. */
export async function handleWebhook(request: Request, provider: ProviderName): Promise<Response> {
  if (!isDbConfigured()) return json({ error: 'not_configured' }, 503)

  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > MAX_WEBHOOK_BYTES) return json({ error: 'body_too_large' }, 413)
  // Read the exact bytes. Re-serialising parsed JSON would change them and break the signature.
  const rawBody = Buffer.from(await request.arrayBuffer()).toString('utf8')

  let secrets
  try {
    secrets = webhookSecretsFor(provider)
  } catch (err) {
    if (err instanceof ProviderNotConfiguredError) return json({ error: 'provider_not_configured' }, 503)
    throw err
  }

  const ctx = appContext()
  const result = await receiveDelivery(ctx, {
    provider,
    rawBody,
    signatureHeader: request.headers.get('paystack-signature'),
    legacyHeader: request.headers.get('x-paystack-signature'),
    nowSeconds: Math.floor(Date.now() / 1000),
    secrets,
  })

  if (result.httpStatus !== 200) return json({ error: result.reason }, result.httpStatus)

  // Acknowledge now; credit after the response. If this background step dies, the event is still
  // in the inbox and the retry worker (daily cron) or the next delivery picks it up. A repeat
  // delivery is a good moment to retry an event that failed before; the lease stops double work.
  after(() => processEvent(ctx, result.eventId, { ignoreSchedule: !result.isNew }).then(() => undefined))
  return json({ received: true, duplicate: !result.isNew })
}
