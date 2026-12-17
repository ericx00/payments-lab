import type { Db } from '../db'
import { hmacSha512Hex } from '../crypto'
import { readConfig } from '../env'
import type { InitializeInput, PaymentProvider, ProviderTransaction } from './types'

interface SimRow {
  reference: string
  provider_txn_id: number
  amount: number
  currency: string
  status: 'pending' | 'success' | 'failed' | 'abandoned'
}

/**
 * A stand-in for Paystack that lives in our own database. It lets anyone try the full flow without
 * a Paystack account, and lets the chaos lab script failures that a real provider cannot be asked
 * to produce on demand. It signs its webhooks with the same v1 scheme Paystack uses.
 */
export class SimulatorProvider implements PaymentProvider {
  readonly name = 'simulator' as const

  constructor(
    private readonly db: Db,
    private readonly siteUrl: string,
  ) {}

  async initialize(input: InitializeInput): Promise<{ authorizationUrl: string }> {
    await this.db.rpc('sim_create', { p_reference: input.reference, p_amount: input.amount, p_currency: input.currency })
    return { authorizationUrl: `${this.siteUrl}/sim/checkout/${encodeURIComponent(input.reference)}` }
  }

  async verify(reference: string): Promise<ProviderTransaction> {
    const row = await this.db.rpc<SimRow | null>('sim_get', { p_reference: reference })
    if (!row) return { status: 'not_found', amount: null, currency: null, providerTxnId: null, gatewayResponse: null }
    return {
      status: row.status,
      amount: Number(row.amount),
      currency: row.currency,
      providerTxnId: `sim_${row.provider_txn_id}`,
      gatewayResponse: row.status === 'success' ? 'Approved (simulated)' : null,
    }
  }
}

/**
 * The simulator's webhook signing secret is derived from the server's database secret, so it needs
 * no extra configuration and is never known to the browser.
 */
export function simulatorWebhookSecret(env: NodeJS.ProcessEnv = process.env): string {
  const base = readConfig(env).supabaseSecretKey ?? env.DATABASE_URL
  if (!base) throw new Error('No secret available to sign simulator webhooks')
  return `whsec_sim_${hmacSha512Hex(base, 'payments-lab/simulator-webhook/v1').slice(0, 48)}`
}
