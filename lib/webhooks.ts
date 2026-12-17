import type { Db } from './db'
import type { PaymentProvider, ProviderName } from './providers/types'
import { ProviderUnavailableError } from './providers/types'
import { verifyPaystackDelivery, verifyV1, type SignatureCheck } from './signatures'

export interface PaymentsContext {
  db: Db
  providerFor(name: ProviderName): PaymentProvider
  /** Set only by the chaos lab, never from a request, so lab rows stay apart from real ones. */
  labRunId?: string | null
}

export const MAX_WEBHOOK_BYTES = 64 * 1024

export interface DeliveryInput {
  provider: ProviderName
  rawBody: string
  signatureHeader: string | null
  legacyHeader: string | null
  nowSeconds: number
  secrets: { webhookSecret: string | null; secretKey: string }
}

export type DeliveryResult =
  | { httpStatus: 401; reason: string }
  | { httpStatus: 400; reason: string }
  | { httpStatus: 200; eventId: number; isNew: boolean; eventType: string }

interface WebhookPayload {
  event: string
  data: { id?: number | string; reference?: string }
}

export function parsePayload(rawBody: string): WebhookPayload | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const p = parsed as { event?: unknown; data?: unknown }
  if (typeof p.event !== 'string' || p.event.length > 100) return null
  const data = (p.data && typeof p.data === 'object' ? p.data : {}) as WebhookPayload['data']
  return { event: p.event, data }
}

export function verifyDelivery(input: DeliveryInput): SignatureCheck {
  if (input.provider === 'simulator') {
    const v = verifyV1(input.rawBody, input.signatureHeader, input.secrets.webhookSecret ?? '', input.nowSeconds)
    return v.ok ? { ok: true, scheme: 'simulator-v1', timestamp: v.timestamp } : v
  }
  return verifyPaystackDelivery({
    rawBody: input.rawBody,
    signatureHeader: input.signatureHeader,
    legacyHeader: input.legacyHeader,
    webhookSecret: input.secrets.webhookSecret,
    secretKey: input.secrets.secretKey,
    nowSeconds: input.nowSeconds,
  })
}

/**
 * Step 1 of 2, on the request path: authenticate, then store. Nothing else.
 * Paystack only needs a fast 200; the money work happens in processEvent, which can be retried.
 */
export async function receiveDelivery(ctx: PaymentsContext, input: DeliveryInput): Promise<DeliveryResult> {
  if (Buffer.byteLength(input.rawBody, 'utf8') > MAX_WEBHOOK_BYTES) return { httpStatus: 400, reason: 'body_too_large' }

  // Authenticate the exact bytes received, before parsing anything.
  const check = verifyDelivery(input)
  if (!check.ok) return { httpStatus: 401, reason: check.reason }

  const payload = parsePayload(input.rawBody)
  if (!payload) return { httpStatus: 400, reason: 'invalid_json' }

  const reference = typeof payload.data.reference === 'string' ? payload.data.reference.slice(0, 100) : null
  const id = payload.data.id === undefined || payload.data.id === null ? null : String(payload.data.id)
  // Paystack retries and resends carry the same event and transaction id, so this key is what makes
  // a delivery idempotent. The UNIQUE(provider, dedupe_key) constraint enforces it.
  const dedupeKey = `${payload.event}:${id ?? reference ?? 'none'}`

  const recorded = await ctx.db.rpc<{ event_id: number; is_new: boolean }>('record_webhook_event', {
    p_provider: input.provider,
    p_dedupe_key: dedupeKey,
    p_event_type: payload.event,
    p_reference: reference,
    p_raw_body: input.rawBody,
    p_signature_scheme: check.scheme,
    p_lab_run_id: ctx.labRunId ?? null,
  })
  return { httpStatus: 200, eventId: Number(recorded.event_id), isNew: recorded.is_new, eventType: payload.event }
}

export type CaptureOutcome =
  | 'captured'
  | 'already_captured'
  | 'amount_mismatch'
  | 'unknown_reference'
  | 'payment_failed'
  | 'not_paid_yet'
  | 'abandoned'
  | 'not_found_at_provider'

/**
 * The only path to revenue: ask the provider what really happened, then apply it exactly once.
 * Used by the webhook worker, the browser redirect and the daily reconciler alike.
 */
export async function verifyAndCapture(
  ctx: PaymentsContext,
  provider: ProviderName,
  reference: string,
  source: 'webhook' | 'callback' | 'reconcile',
): Promise<{ outcome: CaptureOutcome; providerStatus: string }> {
  const tx = await ctx.providerFor(provider).verify(reference)
  switch (tx.status) {
    case 'success': {
      if (tx.amount === null || !tx.currency || !tx.providerTxnId) {
        throw new ProviderUnavailableError('Provider reported success without amount, currency or id')
      }
      const r = await ctx.db.rpc<{ result: string }>('apply_capture', {
        p_reference: reference,
        p_provider_txn_id: tx.providerTxnId,
        p_amount: tx.amount,
        p_currency: tx.currency,
        p_source: source,
      })
      const map: Record<string, CaptureOutcome> = {
        applied: 'captured',
        already_applied: 'already_captured',
        amount_mismatch: 'amount_mismatch',
        unknown_reference: 'unknown_reference',
      }
      return { outcome: map[r.result] ?? 'unknown_reference', providerStatus: tx.status }
    }
    case 'failed':
      await ctx.db.rpc('mark_order', { p_reference: reference, p_status: 'failed', p_reason: tx.gatewayResponse ?? 'Payment failed' })
      return { outcome: 'payment_failed', providerStatus: tx.status }
    case 'abandoned':
      return { outcome: 'abandoned', providerStatus: tx.status }
    case 'not_found':
      return { outcome: 'not_found_at_provider', providerStatus: tx.status }
    default:
      return { outcome: 'not_paid_yet', providerStatus: tx.status }
  }
}

interface ClaimedEvent {
  id: number
  provider: ProviderName
  event_type: string
  reference: string | null
  attempts: number
}

/** Step 2 of 2: process one stored event. Safe to run concurrently and to repeat. */
export async function processEvent(
  ctx: PaymentsContext,
  eventId: number,
  opts: { ignoreSchedule?: boolean } = {},
): Promise<{ claimed: boolean; status?: string; outcome?: string }> {
  const claim = await ctx.db.rpc<{ claimed: boolean; event?: ClaimedEvent }>('claim_webhook_event', {
    p_event_id: eventId,
    p_ignore_schedule: opts.ignoreSchedule ?? false,
  })
  if (!claim.claimed || !claim.event) return { claimed: false }
  const e = claim.event

  const complete = async (status: 'processed' | 'ignored' | 'retrying', outcome: string, error: string | null = null) => {
    const r = await ctx.db.rpc<{ status: string }>('complete_webhook_event', {
      p_event_id: e.id,
      p_status: status,
      p_outcome: outcome,
      p_error: error,
    })
    return { claimed: true, status: r.status, outcome }
  }

  try {
    if (e.event_type !== 'charge.success') return await complete('ignored', `event type ${e.event_type} is not handled`)
    if (!e.reference) return await complete('ignored', 'event has no reference')

    // The webhook body is only a hint. Paystack's own record decides what gets credited.
    const { outcome, providerStatus } = await verifyAndCapture(ctx, e.provider, e.reference, 'webhook')
    switch (outcome) {
      case 'captured':
        return await complete('processed', 'captured')
      case 'already_captured':
        return await complete('processed', 'already captured, nothing to do')
      case 'amount_mismatch':
        return await complete('processed', 'flagged: provider amount differs from the order')
      case 'payment_failed':
        return await complete('processed', 'provider reports the payment failed')
      case 'unknown_reference':
        return await complete('ignored', 'no order with this reference')
      default:
        // Signed "success" but the provider does not (yet) agree: do not credit, try again later.
        return await complete('retrying', `webhook says paid but provider says ${providerStatus}; not credited`)
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return await complete('retrying', 'error while processing; will retry', message.slice(0, 500))
  }
}

/** The retry worker: process whatever is due. Lab runs pass their id to drain only their own events. */
export async function drainDue(ctx: PaymentsContext, limit = 25): Promise<{ processed: number }> {
  const ids = await ctx.db.rpc<number[]>('due_webhook_events', { p_limit: limit, p_lab_run_id: ctx.labRunId ?? null })
  let processed = 0
  for (const id of ids) {
    const r = await processEvent(ctx, Number(id), { ignoreSchedule: Boolean(ctx.labRunId) })
    if (r.claimed) processed += 1
  }
  return { processed }
}
