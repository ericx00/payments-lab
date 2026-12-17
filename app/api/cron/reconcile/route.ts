import { appContext } from '@/lib/context'
import { isDbConfigured } from '@/lib/db'
import { readConfig } from '@/lib/env'
import { json } from '@/lib/http'
import { reconcile } from '@/lib/reconcile'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * Vercel Cron calls this once a day (Hobby allows one run per day). It is safe to leave public:
 * a database-side cooldown and advisory lock mean extra calls do nothing. If CRON_SECRET is set,
 * the Bearer token Vercel sends is required as well.
 */
export async function GET(request: Request) {
  const { cronSecret } = readConfig()
  if (cronSecret && request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return json({ error: 'unauthorized' }, 401)
  }
  if (!isDbConfigured()) return json({ error: 'not_configured' }, 503)
  const summary = await reconcile(appContext())
  return json(summary)
}
