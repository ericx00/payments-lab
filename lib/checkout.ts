import { DEMO_ITEM } from './env'
import { newReference, randomToken, requestHash } from './crypto'
import type { ProviderName } from './providers/types'
import type { PaymentsContext } from './webhooks'

export interface OrderRow {
  id: string
  reference: string
  provider: ProviderName
  email: string
  amount: number
  currency: string
  status: 'pending' | 'paid' | 'failed' | 'abandoned' | 'flagged'
  status_reason: string | null
  authorization_url: string | null
  provider_txn_id: string | null
  lab_run_id: string | null
  created_at: string
  paid_at: string | null
}

export type CheckoutResult =
  | { ok: true; replayed: boolean; reference: string; authorizationUrl: string }
  | { ok: false; error: 'idempotency_key_reused' | 'invalid_idempotency_key' }

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{16,200}$/

/**
 * Start a checkout exactly once per idempotency key. A double click, a refresh or a network retry
 * with the same key returns the same order and the same payment page, never a second charge.
 */
export async function startCheckout(
  ctx: PaymentsContext,
  input: {
    idempotencyKey: string
    provider: ProviderName
    currency: string
    callbackUrlFor: (reference: string) => string
    /** Lab only: lets a scenario prepare the simulated provider before the order exists. */
    reference?: string
    amount?: number
  },
): Promise<CheckoutResult> {
  if (!IDEMPOTENCY_KEY_PATTERN.test(input.idempotencyKey)) return { ok: false, error: 'invalid_idempotency_key' }

  const amount = input.amount ?? DEMO_ITEM.amount
  // The hash covers what the caller asked for. Server-chosen values (reference, email) are left out
  // so that a genuine retry matches, while reusing the key for a different purchase is refused.
  const hash = requestHash({ item: DEMO_ITEM.name, amount, currency: input.currency, provider: input.provider })

  const created = await ctx.db.rpc<{ created?: boolean; order?: OrderRow; error?: string }>('create_order', {
    p_idempotency_key: input.idempotencyKey,
    p_request_hash: hash,
    p_reference: input.reference ?? newReference(input.provider === 'paystack' ? 'pl' : 'sim'),
    p_provider: input.provider,
    // No personal data: every buyer gets a synthetic address on the reserved example.com domain.
    p_email: `buyer-${randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, 'x')}@example.com`,
    p_amount: amount,
    p_currency: input.currency,
    p_lab_run_id: ctx.labRunId ?? null,
  })
  if (created.error === 'idempotency_key_reused') return { ok: false, error: 'idempotency_key_reused' }
  const order = created.order
  if (!order) throw new Error('create_order returned no order')

  if (order.authorization_url) {
    return { ok: true, replayed: true, reference: order.reference, authorizationUrl: order.authorization_url }
  }

  try {
    const { authorizationUrl } = await ctx.providerFor(order.provider).initialize({
      reference: order.reference,
      email: order.email,
      amount: Number(order.amount),
      currency: order.currency,
      callbackUrl: input.callbackUrlFor(order.reference),
    })
    await ctx.db.rpc('set_checkout_url', { p_reference: order.reference, p_authorization_url: authorizationUrl })
  } catch (err) {
    // A concurrent retry with the same key may have initialised the payment first. If so, use it.
    const fresh = await getOrder(ctx, order.reference)
    if (!fresh?.order.authorization_url) throw err
  }

  const final = await getOrder(ctx, order.reference)
  if (!final?.order.authorization_url) throw new Error('checkout URL missing after initialise')
  return { ok: true, replayed: !created.created, reference: order.reference, authorizationUrl: final.order.authorization_url }
}

export interface OrderDetails {
  order: OrderRow
  journal: Array<{ id: number; source: string; amount: number; currency: string; provider_txn_id: string; created_at: string }>
  events: Array<{
    id: number
    event_type: string
    status: string
    outcome: string | null
    attempts: number
    duplicate_deliveries: number
    received_at: string
  }>
}

export async function getOrder(ctx: PaymentsContext, reference: string): Promise<OrderDetails | null> {
  return ctx.db.rpc<OrderDetails | null>('get_order', { p_reference: reference })
}
