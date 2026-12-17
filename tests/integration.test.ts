import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { getOrder, startCheckout } from '../lib/checkout'
import { randomToken } from '../lib/crypto'
import { runLab, SCENARIOS } from '../lib/lab'
import { SimulatorProvider } from '../lib/providers/simulator'
import { reconcile } from '../lib/reconcile'
import { deliverSimulatorEvent, getSimTransaction, simulatorChargeEvent } from '../lib/simulator-events'
import { processEvent, type PaymentsContext } from '../lib/webhooks'
import { makePool, PgDb } from './helpers/pg-db'

let pool: pg.Pool
let db: PgDb
let ctx: PaymentsContext
const secret = 'whsec_sim_test'

beforeAll(() => {
  pool = makePool()
  db = new PgDb(pool)
  const sim = new SimulatorProvider(db, 'https://app.test')
  ctx = { db, providerFor: () => sim }
})

afterAll(async () => {
  await pool.end()
})

async function realPaidOrder() {
  const checkout = await startCheckout(ctx, {
    idempotencyKey: randomToken(18),
    provider: 'simulator',
    currency: 'KES',
    callbackUrlFor: (ref) => `https://app.test/orders/${ref}`,
  })
  if (!checkout.ok) throw new Error(checkout.error)
  await db.rpc('sim_set_status', { p_reference: checkout.reference, p_status: 'success' })
  return checkout.reference
}

describe('chaos lab', () => {
  it('passes every scenario and leaves the ledger consistent', async () => {
    const report = await runLab({ db, currency: 'KES', simulatorSecret: secret })
    for (const s of report.scenarios) {
      const failed = s.assertions.filter((a) => !a.passed)
      expect({ scenario: s.id, error: s.error, failed }).toEqual({ scenario: s.id, error: undefined, failed: [] })
    }
    expect(report.scenarios).toHaveLength(SCENARIOS.length)
    expect(report.invariantViolations).toEqual([])
    expect(report.passed).toBe(true)
  })

  it('can run a single scenario', async () => {
    const report = await runLab({ db, currency: 'KES', simulatorSecret: secret }, ['duplicate_storm'])
    expect(report.scenarios.map((s) => s.id)).toEqual(['duplicate_storm'])
    expect(report.passed).toBe(true)
  })
})

describe('ledger', () => {
  it('lets only one of 25 concurrent captures through', async () => {
    const reference = await realPaidOrder()
    const results = await Promise.all(
      Array.from({ length: 25 }, (_, i) =>
        db.rpc<{ result: string }>('apply_capture', {
          p_reference: reference,
          p_provider_txn_id: `txn-${i}`,
          p_amount: 10000,
          p_currency: 'KES',
          p_source: 'webhook',
        }),
      ),
    )
    expect(results.filter((r) => r.result === 'applied')).toHaveLength(1)
    expect(results.filter((r) => r.result === 'already_applied')).toHaveLength(24)
    const order = await getOrder(ctx, reference)
    expect(order?.journal).toHaveLength(1)
  })

  it('is append-only: real entries cannot be updated, deleted or truncated', async () => {
    const reference = await realPaidOrder()
    await db.rpc('apply_capture', { p_reference: reference, p_provider_txn_id: 't', p_amount: 10000, p_currency: 'KES', p_source: 'webhook' })
    await expect(pool.query('update public.ledger_postings set amount = amount * 2')).rejects.toThrow(/append-only/)
    await expect(pool.query('delete from public.ledger_journal')).rejects.toThrow(/append-only/)
    await expect(pool.query('truncate public.ledger_postings cascade')).rejects.toThrow(/append-only/)
    // Even the purge switch does not unlock real (non-lab) rows.
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query("select set_config('payments_lab.purging_lab_data', 'on', true)")
      await expect(client.query('delete from public.ledger_postings')).rejects.toThrow(/append-only/)
    } finally {
      await client.query('rollback')
      client.release()
    }
  })

  it('purges only chaos-lab rows', async () => {
    await runLab({ db, currency: 'KES', simulatorSecret: secret }, ['duplicate_storm'])
    const before = await pool.query('select count(*)::int as n from public.orders where lab_run_id is null')
    const purged = await db.rpc<{ lab_orders_deleted: number }>('purge_lab_data', { p_older_than_seconds: 0 })
    expect(purged.lab_orders_deleted).toBeGreaterThan(0)
    const after = await pool.query('select count(*)::int as n from public.orders where lab_run_id is null')
    const lab = await pool.query('select count(*)::int as n from public.orders where lab_run_id is not null')
    expect(after.rows[0].n).toBe(before.rows[0].n)
    expect(lab.rows[0].n).toBe(0)
    const inv = await db.rpc<Record<string, number>>('ledger_invariants', {})
    expect(inv.unbalanced_journals).toBe(0)
    expect(inv.paid_without_capture).toBe(0)
  })
})

describe('webhook to ledger, end to end', () => {
  it('credits a genuine delivery once and ignores later duplicates', async () => {
    const reference = await realPaidOrder()
    const row = await getSimTransaction(db, reference)
    const body = simulatorChargeEvent(row!)
    const first = await deliverSimulatorEvent(ctx, secret, body)
    expect(first.httpStatus).toBe(200)
    if (first.httpStatus !== 200) return
    expect((await processEvent(ctx, first.eventId)).outcome).toBe('captured')
    const again = await deliverSimulatorEvent(ctx, secret, body)
    expect(again).toMatchObject({ httpStatus: 200, isNew: false, eventId: first.eventId })
    expect((await processEvent(ctx, first.eventId)).claimed).toBe(false)
    const order = await getOrder(ctx, reference)
    expect(order?.order.status).toBe('paid')
    expect(order?.journal).toHaveLength(1)
  })

  it('ignores event types it does not handle', async () => {
    const d = await deliverSimulatorEvent(ctx, secret, JSON.stringify({ event: 'transfer.success', data: { id: 1, reference: 'x' } }))
    expect(d.httpStatus).toBe(200)
    if (d.httpStatus !== 200) return
    expect(await processEvent(ctx, d.eventId)).toMatchObject({ status: 'ignored' })
  })

  it('rejects invalid JSON with a valid signature as a 400, not a crash', async () => {
    const d = await deliverSimulatorEvent(ctx, secret, '{not json')
    expect(d).toEqual({ httpStatus: 400, reason: 'invalid_json' })
  })
})

describe('reconciler', () => {
  it('captures a payment whose webhook never arrived, then respects its cooldown', async () => {
    const reference = await realPaidOrder()
    await pool.query("update public.orders set created_at = now() - interval '20 minutes' where reference = $1", [reference])
    await pool.query('delete from public.reconcile_runs')
    const summary = await reconcile(ctx)
    expect(summary.captured).toBeGreaterThanOrEqual(1)
    const order = await getOrder(ctx, reference)
    expect(order?.order.status).toBe('paid')
    expect(order?.journal[0]?.source).toBe('reconcile')
    expect(await reconcile(ctx)).toEqual({ skipped: 'cooldown' })
  })
})
