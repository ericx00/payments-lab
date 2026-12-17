// Server-side configuration. Nothing in this file is ever sent to the browser.

export type PaystackMode =
  | { enabled: true; secretKey: string; webhookSecret: string | null }
  | { enabled: false; reason: 'not_configured' | 'live_key_refused' }

export interface Config {
  supabaseUrl: string | null
  supabaseSecretKey: string | null
  paystack: PaystackMode
  currency: string
  siteUrl: string | null
  cronSecret: string | null
}

function clean(value: string | undefined): string | null {
  const v = value?.trim()
  return v ? v : null
}

export function paystackMode(secretKey: string | null, webhookSecret: string | null): PaystackMode {
  if (!secretKey) return { enabled: false, reason: 'not_configured' }
  // This is a portfolio demo: it must never move real money, so live keys are refused outright.
  if (!/^(sk|rk)_test_/.test(secretKey)) return { enabled: false, reason: 'live_key_refused' }
  return { enabled: true, secretKey, webhookSecret }
}

export function siteUrlFrom(env: NodeJS.ProcessEnv): string | null {
  const explicit = clean(env.SITE_URL)
  if (explicit) return explicit.replace(/\/+$/, '')
  const production = clean(env.VERCEL_PROJECT_PRODUCTION_URL)
  if (production) return `https://${production}`
  const deployment = clean(env.VERCEL_URL)
  if (deployment) return `https://${deployment}`
  return null
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const currency = (clean(env.PAYSTACK_CURRENCY) ?? 'KES').toUpperCase()
  return {
    supabaseUrl: clean(env.SUPABASE_URL),
    supabaseSecretKey: clean(env.SUPABASE_SECRET_KEY) ?? clean(env.SUPABASE_SERVICE_ROLE_KEY),
    paystack: paystackMode(clean(env.PAYSTACK_SECRET_KEY), clean(env.PAYSTACK_WEBHOOK_SECRET)),
    currency: /^[A-Z]{3}$/.test(currency) ? currency : 'KES',
    siteUrl: siteUrlFrom(env),
    cronSecret: clean(env.CRON_SECRET),
  }
}

/** The demo item. Amounts are always in the currency's smallest unit (kobo, cents). */
export const DEMO_ITEM = { name: 'Payments Lab sticker pack', amount: 10_000 } as const
