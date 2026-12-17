import { getDb } from './db'
import { readConfig } from './env'
import { PaystackProvider } from './providers/paystack'
import { SimulatorProvider, simulatorWebhookSecret } from './providers/simulator'
import type { PaymentProvider, ProviderName } from './providers/types'
import type { PaymentsContext } from './webhooks'

export class ProviderNotConfiguredError extends Error {}

export function siteUrlOrFail(): string {
  const url = readConfig().siteUrl
  if (!url) throw new Error('SITE_URL is not set')
  return url
}

/** The production context: Supabase plus whichever providers are configured. */
export function appContext(): PaymentsContext {
  const db = getDb()
  const config = readConfig()
  const providers: Partial<Record<ProviderName, PaymentProvider>> = {}
  return {
    db,
    providerFor(name) {
      const existing = providers[name]
      if (existing) return existing
      let created: PaymentProvider
      if (name === 'paystack') {
        if (!config.paystack.enabled) throw new ProviderNotConfiguredError('Paystack test mode is not configured')
        created = new PaystackProvider(config.paystack.secretKey)
      } else {
        created = new SimulatorProvider(db, siteUrlOrFail())
      }
      providers[name] = created
      return created
    },
  }
}

export function webhookSecretsFor(name: ProviderName): { webhookSecret: string | null; secretKey: string } {
  if (name === 'simulator') return { webhookSecret: simulatorWebhookSecret(), secretKey: '' }
  const { paystack } = readConfig()
  if (!paystack.enabled) throw new ProviderNotConfiguredError('Paystack test mode is not configured')
  return { webhookSecret: paystack.webhookSecret, secretKey: paystack.secretKey }
}
