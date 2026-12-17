import { getDb, isDbConfigured } from '@/lib/db'
import { readConfig } from '@/lib/env'
import { clientKey, isSameOrigin, json, withinLimit } from '@/lib/http'
import { runLab, SCENARIOS } from '@/lib/lab'
import { simulatorWebhookSecret } from '@/lib/providers/simulator'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return json({ error: 'cross_site_request' }, 403)
  if (!isDbConfigured()) return json({ error: 'not_configured' }, 503)

  const body = (await request.json().catch(() => ({}))) as { scenario?: unknown }
  const only =
    typeof body.scenario === 'string' && SCENARIOS.some((s) => s.id === body.scenario) ? [body.scenario] : undefined

  const db = getDb()
  const ip = clientKey(request)
  const allowed = (await withinLimit(db, `lab:${ip}`, 6, 60)) && (await withinLimit(db, 'lab:all', 60, 3600))
  if (!allowed) return json({ error: 'rate_limited' }, 429)

  const report = await runLab({ db, currency: readConfig().currency, simulatorSecret: simulatorWebhookSecret() }, only)
  return json(report)
}
