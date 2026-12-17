import type { ProviderName } from './providers/types'
import { drainDue, verifyAndCapture, type PaymentsContext } from './webhooks'

export interface ReconcileSummary {
  skipped?: 'cooldown'
  retried_events?: number
  checked?: number
  captured?: number
  failed?: number
  still_pending?: number
  errors?: number
  purged?: unknown
  invariants?: unknown
}

/**
 * The daily safety net. Webhooks can be lost (endpoint down for longer than Paystack retries,
 * misconfigured URL), so once a day every order still pending after 10 minutes is checked against
 * the provider directly, and any due retries in the webhook inbox are processed.
 */
export async function reconcile(ctx: PaymentsContext): Promise<ReconcileSummary> {
  const runId = await ctx.db.rpc<number | null>('reconcile_begin', { p_cooldown_seconds: 600 })
  if (runId === null) return { skipped: 'cooldown' }

  const summary: ReconcileSummary = { checked: 0, captured: 0, failed: 0, still_pending: 0, errors: 0 }
  try {
    summary.retried_events = (await drainDue(ctx, 50)).processed

    const candidates = await ctx.db.rpc<Array<{ reference: string; provider: ProviderName }>>('reconcile_candidates', {
      p_min_age_seconds: 600,
      p_limit: 50,
    })
    for (const c of candidates) {
      summary.checked! += 1
      try {
        const { outcome } = await verifyAndCapture(ctx, c.provider, c.reference, 'reconcile')
        if (outcome === 'captured') summary.captured! += 1
        else if (outcome === 'payment_failed') summary.failed! += 1
        else if (outcome === 'abandoned' || outcome === 'not_found_at_provider') {
          await ctx.db.rpc('mark_order', {
            p_reference: c.reference,
            p_status: 'abandoned',
            p_reason: 'No completed payment at the provider when reconciled',
          })
        } else summary.still_pending! += 1
      } catch {
        summary.errors! += 1
      }
    }

    summary.purged = await ctx.db.rpc('purge_lab_data', { p_older_than_seconds: 86_400 })
    summary.invariants = await ctx.db.rpc('ledger_invariants', { p_lab_run_id: null })
  } finally {
    await ctx.db.rpc('reconcile_finish', { p_run_id: runId, p_summary: summary })
  }
  return summary
}
