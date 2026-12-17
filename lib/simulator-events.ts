import type { Db } from './db'
import { signV1 } from './signatures'
import { receiveDelivery, type DeliveryResult, type PaymentsContext } from './webhooks'

interface SimRow {
  reference: string
  provider_txn_id: number
  amount: number
  currency: string
  status: string
}

/** A Paystack-shaped charge.success body for a simulated transaction. */
export function simulatorChargeEvent(row: SimRow, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    event: 'charge.success',
    data: {
      id: Number(row.provider_txn_id),
      reference: row.reference,
      amount: Number(row.amount),
      currency: row.currency,
      status: 'success',
      channel: 'card',
      gateway_response: 'Approved (simulated)',
      paid_at: new Date().toISOString(),
      ...overrides,
    },
  })
}

export async function getSimTransaction(db: Db, reference: string): Promise<SimRow | null> {
  return db.rpc<SimRow | null>('sim_get', { p_reference: reference })
}

/** Sign and hand a simulated webhook to the same receive path that real Paystack deliveries use. */
export async function deliverSimulatorEvent(
  ctx: PaymentsContext,
  secret: string,
  rawBody: string,
  opts: { timestamp?: number; header?: string | null } = {},
): Promise<DeliveryResult> {
  const now = Math.floor(Date.now() / 1000)
  const header = opts.header === undefined ? signV1(rawBody, secret, opts.timestamp ?? now, 'sim_key') : opts.header
  return receiveDelivery(ctx, {
    provider: 'simulator',
    rawBody,
    signatureHeader: header,
    legacyHeader: null,
    nowSeconds: now,
    secrets: { webhookSecret: secret, secretKey: '' },
  })
}
