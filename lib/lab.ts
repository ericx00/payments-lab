import { randomUUID } from 'node:crypto'
import { startCheckout, getOrder } from './checkout'
import { newReference, randomToken } from './crypto'
import type { Db } from './db'
import { SimulatorProvider } from './providers/simulator'
import { ProviderUnavailableError, type PaymentProvider, type ProviderTransaction } from './providers/types'
import { signV1 } from './signatures'
import { deliverSimulatorEvent, getSimTransaction, simulatorChargeEvent } from './simulator-events'
import { drainDue, processEvent, verifyAndCapture, type PaymentsContext } from './webhooks'

export interface ScenarioInfo {
  id: string
  title: string
  attack: string
  defence: string
}

export const SCENARIOS: ScenarioInfo[] = [
  {
    id: 'double_click_checkout',
    title: 'Five clicks on Pay',
    attack: 'The buyer clicks Pay five times at once, then the same idempotency key is reused for a different amount.',
    defence: 'UNIQUE idempotency key and a request hash: one order, one payment page, and the reuse is refused.',
  },
  {
    id: 'duplicate_storm',
    title: 'Same webhook, ten times at once',
    attack: 'Ten identical charge.success deliveries arrive together and ten workers process them together.',
    defence: 'UNIQUE(provider, event id) in the inbox, a row lock on the order and UNIQUE(order, capture) in the ledger.',
  },
  {
    id: 'retry_resigned',
    title: 'Retries with fresh signatures',
    attack: 'Paystack retries the same event three times, re-signing each one with a new timestamp.',
    defence: 'Dedupe on the event and transaction id, not on the signature, so all three are accepted and stored once.',
  },
  {
    id: 'forged_signature',
    title: 'Forged and tampered webhooks',
    attack: 'A body edited after signing, a body signed with the wrong secret, and a body with no signature.',
    defence: 'HMAC-SHA512 over the exact raw bytes, compared in constant time. All three get 401 and are never stored.',
  },
  {
    id: 'replayed_capture',
    title: 'Replay of an old, genuine webhook',
    attack: 'A real signed delivery captured 15 minutes ago is sent again.',
    defence: 'The signed timestamp must be within 5 minutes of the server clock.',
  },
  {
    id: 'signed_but_unpaid',
    title: 'Signed "paid" for an unpaid charge',
    attack: 'A correctly signed charge.success arrives for a transaction the provider still shows as pending.',
    defence: 'The webhook is only a hint. The server asks the provider before crediting, so nothing is credited.',
  },
  {
    id: 'webhook_vs_redirect_race',
    title: 'Webhook and redirect race',
    attack: 'The webhook worker, three browser redirects and the reconciler all try to credit the same payment at once.',
    defence: 'Every path goes through the same apply_capture function, which can only succeed once per order.',
  },
  {
    id: 'amount_tampering',
    title: 'Paid less than the price',
    attack: 'The provider reports 1.00 paid for a 100.00 order.',
    defence: 'The verified amount and currency must match the order, or the order is flagged and nothing is credited.',
  },
  {
    id: 'provider_outage',
    title: 'Provider outage during processing',
    attack: 'The provider API fails twice while the webhook is being processed.',
    defence: 'The event is already stored, so it is retried with backoff and credited once the provider is back.',
  },
]

export interface Assertion {
  name: string
  passed: boolean
  detail: string
}

export interface ScenarioReport extends ScenarioInfo {
  passed: boolean
  steps: string[]
  assertions: Assertion[]
  durationMs: number
  error?: string
}

export interface LabReport {
  labRunId: string
  startedAt: string
  durationMs: number
  passed: boolean
  scenarios: ScenarioReport[]
  invariants: Record<string, number>
  invariantViolations: string[]
}

/** Fails verify() a set number of times with a retryable error, like an API returning 503. */
class FlakyProvider implements PaymentProvider {
  readonly name = 'simulator' as const
  constructor(
    private readonly inner: PaymentProvider,
    private failuresLeft: number,
  ) {}
  initialize(input: Parameters<PaymentProvider['initialize']>[0]) {
    return this.inner.initialize(input)
  }
  async verify(reference: string): Promise<ProviderTransaction> {
    if (this.failuresLeft > 0) {
      this.failuresLeft -= 1
      throw new ProviderUnavailableError('Simulated provider outage (HTTP 503)')
    }
    return this.inner.verify(reference)
  }
}

class Recorder {
  steps: string[] = []
  assertions: Assertion[] = []
  step(text: string) {
    this.steps.push(text)
  }
  expect(name: string, passed: boolean, detail: string) {
    this.assertions.push({ name, passed, detail })
  }
}

interface LabDeps {
  db: Db
  currency: string
  simulatorSecret: string
}

type ScenarioFn = (env: ScenarioEnv) => Promise<void>

interface ScenarioEnv {
  ctx: PaymentsContext
  rec: Recorder
  deps: LabDeps
  useProvider(p: PaymentProvider): void
  paidOrder(opts?: { approve?: boolean; reference?: string }): Promise<{ reference: string; body: string }>
}

const now = () => Math.floor(Date.now() / 1000)

const scenarios: Record<string, ScenarioFn> = {
  async double_click_checkout({ ctx, rec, deps }) {
    const key = randomToken(18)
    const attempt = (amount?: number) =>
      startCheckout(ctx, {
        idempotencyKey: key,
        provider: 'simulator',
        currency: deps.currency,
        callbackUrlFor: () => 'https://lab.invalid/',
        amount,
      })
    const results = await Promise.all(Array.from({ length: 5 }, () => attempt()))
    const ok = results.filter((r) => r.ok)
    const refs = new Set(ok.map((r) => (r.ok ? r.reference : '')))
    const urls = new Set(ok.map((r) => (r.ok ? r.authorizationUrl : '')))
    rec.step('Sent 5 concurrent checkout requests with the same idempotency key')
    rec.expect('All five succeeded', ok.length === 5, `${ok.length} of 5 returned a payment page`)
    rec.expect('Exactly one order was created', refs.size === 1, `${refs.size} distinct order(s)`)
    rec.expect('Every request got the same payment page', urls.size === 1, `${urls.size} distinct URL(s)`)

    const reuse = await attempt(99_900)
    rec.step('Reused the key for a different amount')
    rec.expect('Reuse for a different request is refused', !reuse.ok && reuse.error === 'idempotency_key_reused', reuse.ok ? 'accepted' : reuse.error)
  },

  async duplicate_storm({ ctx, rec, paidOrder }) {
    const { reference, body } = await paidOrder()
    const header = signV1(body, ctxSecret(ctx), now(), 'sim_key')
    const deliveries = await Promise.all(
      Array.from({ length: 10 }, () => deliverSimulatorEvent(ctx, ctxSecret(ctx), body, { header })),
    )
    rec.step('Delivered the same signed charge.success 10 times concurrently')
    const accepted = deliveries.filter((d) => d.httpStatus === 200)
    const ids = new Set(accepted.map((d) => (d.httpStatus === 200 ? d.eventId : -1)))
    rec.expect('Every delivery was acknowledged with 200', accepted.length === 10, `${accepted.length} of 10`)
    rec.expect('Stored once in the inbox', ids.size === 1, `${ids.size} stored event(s)`)

    const [eventId] = [...ids]
    await Promise.all(Array.from({ length: 10 }, () => processEvent(ctx, eventId!, { ignoreSchedule: true })))
    rec.step('Ran 10 workers on that event at the same time')
    const order = await getOrder(ctx, reference)
    rec.expect('Order is paid', order?.order.status === 'paid', `status ${order?.order.status}`)
    rec.expect('Exactly one capture in the ledger', order?.journal.length === 1, `${order?.journal.length} capture(s)`)
    rec.expect('Duplicates were counted', order?.events[0]?.duplicate_deliveries === 9, `${order?.events[0]?.duplicate_deliveries} duplicate(s) counted`)
  },

  async retry_resigned({ ctx, rec, paidOrder }) {
    const { reference, body } = await paidOrder()
    const results = []
    for (const age of [120, 60, 0]) {
      results.push(await deliverSimulatorEvent(ctx, ctxSecret(ctx), body, { timestamp: now() - age }))
      await drainDue(ctx)
    }
    rec.step('Delivered the same event 3 times, signed 120 s ago, 60 s ago and now, processing after each')
    rec.expect('All three were accepted', results.every((r) => r.httpStatus === 200), results.map((r) => r.httpStatus).join(', '))
    const ids = new Set(results.map((r) => (r.httpStatus === 200 ? r.eventId : -1)))
    rec.expect('Stored once', ids.size === 1, `${ids.size} stored event(s)`)
    const order = await getOrder(ctx, reference)
    rec.expect('Exactly one capture', order?.journal.length === 1, `${order?.journal.length} capture(s)`)
  },

  async forged_signature({ ctx, rec, paidOrder }) {
    const { reference, body } = await paidOrder()
    const genuine = signV1(body, ctxSecret(ctx), now(), 'sim_key')
    const tampered = body.replace(/"amount":\d+/, '"amount":1')
    const a = await deliverSimulatorEvent(ctx, ctxSecret(ctx), tampered, { header: genuine })
    rec.step('Sent a body edited after it was signed')
    rec.expect('Edited body rejected with 401', a.httpStatus === 401, describe(a))
    const b = await deliverSimulatorEvent(ctx, ctxSecret(ctx), body, {
      header: signV1(body, 'whsec_attacker_guess', now(), 'sim_key'),
    })
    rec.step('Sent a body signed with the wrong secret')
    rec.expect('Wrong secret rejected with 401', b.httpStatus === 401, describe(b))
    const c = await deliverSimulatorEvent(ctx, ctxSecret(ctx), body, { header: null })
    rec.step('Sent a body with no signature')
    rec.expect('Missing signature rejected with 401', c.httpStatus === 401, describe(c))
    const order = await getOrder(ctx, reference)
    rec.expect('Nothing was stored', order?.events.length === 0, `${order?.events.length} stored event(s)`)
    rec.expect('Nothing was credited', order?.journal.length === 0 && order?.order.status === 'pending', `status ${order?.order.status}`)
  },

  async replayed_capture({ ctx, rec, paidOrder }) {
    const { reference, body } = await paidOrder()
    const r = await deliverSimulatorEvent(ctx, ctxSecret(ctx), body, { timestamp: now() - 15 * 60 })
    rec.step('Replayed a genuine delivery signed 15 minutes ago')
    rec.expect('Rejected with 401 for an old timestamp', r.httpStatus === 401 && r.reason === 'timestamp_out_of_tolerance', describe(r))
    const order = await getOrder(ctx, reference)
    rec.expect('Nothing was credited', order?.journal.length === 0, `${order?.journal.length} capture(s)`)
  },

  async signed_but_unpaid({ ctx, rec, paidOrder }) {
    const { reference, body } = await paidOrder({ approve: false })
    const r = await deliverSimulatorEvent(ctx, ctxSecret(ctx), body)
    rec.step('Delivered a validly signed charge.success while the provider shows the charge as pending')
    rec.expect('Accepted and stored (the signature is genuine)', r.httpStatus === 200, describe(r))
    await drainDue(ctx)
    rec.step('Processed it: the worker asked the provider before crediting')
    const order = await getOrder(ctx, reference)
    rec.expect('Order still pending', order?.order.status === 'pending', `status ${order?.order.status}`)
    rec.expect('Nothing was credited', order?.journal.length === 0, `${order?.journal.length} capture(s)`)
    rec.expect('Event kept for a later retry', order?.events[0]?.status === 'retrying', `event ${order?.events[0]?.status}`)
  },

  async webhook_vs_redirect_race({ ctx, rec, paidOrder }) {
    const { reference, body } = await paidOrder()
    const d = await deliverSimulatorEvent(ctx, ctxSecret(ctx), body)
    if (d.httpStatus !== 200) throw new Error(`delivery failed: ${describe(d)}`)
    const outcomes = await Promise.all([
      processEvent(ctx, d.eventId, { ignoreSchedule: true }).then((r) => r.outcome ?? 'not claimed'),
      ...Array.from({ length: 3 }, () => verifyAndCapture(ctx, 'simulator', reference, 'callback').then((r) => r.outcome)),
      verifyAndCapture(ctx, 'simulator', reference, 'reconcile').then((r) => r.outcome),
    ])
    rec.step('Ran the webhook worker, 3 browser redirects and the reconciler at the same moment')
    const wins = outcomes.filter((o) => o === 'captured').length
    rec.expect('Exactly one path won', wins === 1, outcomes.join(' | '))
    const order = await getOrder(ctx, reference)
    rec.expect('Exactly one capture', order?.journal.length === 1, `${order?.journal.length} capture(s), via ${order?.journal[0]?.source}`)
    rec.expect('Order is paid', order?.order.status === 'paid', `status ${order?.order.status}`)
  },

  async amount_tampering({ ctx, rec, deps, paidOrder }) {
    const reference = newReference('sim')
    await deps.db.rpc('sim_create', { p_reference: reference, p_amount: 100, p_currency: deps.currency })
    const { body } = await paidOrder({ reference })
    rec.step('The provider recorded 1.00 paid against a 100.00 order')
    const d = await deliverSimulatorEvent(ctx, ctxSecret(ctx), body)
    await drainDue(ctx)
    rec.step('Delivered and processed the signed webhook')
    rec.expect('Webhook accepted', d.httpStatus === 200, describe(d))
    const order = await getOrder(ctx, reference)
    rec.expect('Order flagged for review', order?.order.status === 'flagged', `status ${order?.order.status}: ${order?.order.status_reason}`)
    rec.expect('Nothing was credited', order?.journal.length === 0, `${order?.journal.length} capture(s)`)
  },

  async provider_outage({ ctx, rec, deps, useProvider, paidOrder }) {
    const { reference, body } = await paidOrder()
    useProvider(new FlakyProvider(new SimulatorProvider(deps.db, 'https://lab.invalid'), 2))
    const d = await deliverSimulatorEvent(ctx, ctxSecret(ctx), body)
    if (d.httpStatus !== 200) throw new Error(`delivery failed: ${describe(d)}`)
    rec.step('Webhook stored; the provider API will fail the next 2 calls')
    const statuses: string[] = []
    for (let i = 0; i < 3; i++) {
      const r = await processEvent(ctx, d.eventId, { ignoreSchedule: true })
      statuses.push(r.status ?? 'not claimed')
    }
    rec.step(`Retried 3 times (backoff skipped in the lab): ${statuses.join(', ')}`)
    rec.expect('First two attempts scheduled a retry', statuses[0] === 'retrying' && statuses[1] === 'retrying', statuses.join(', '))
    rec.expect('Third attempt succeeded', statuses[2] === 'processed', statuses[2] ?? '')
    const order = await getOrder(ctx, reference)
    rec.expect('Credited exactly once', order?.journal.length === 1 && order.order.status === 'paid', `${order?.journal.length} capture(s)`)
    rec.expect('Three attempts recorded', order?.events[0]?.attempts === 3, `${order?.events[0]?.attempts} attempt(s)`)
  },
}

const secrets = new WeakMap<PaymentsContext, string>()
function ctxSecret(ctx: PaymentsContext): string {
  const s = secrets.get(ctx)
  if (!s) throw new Error('lab context has no simulator secret')
  return s
}

function describe(r: { httpStatus: number; reason?: string }): string {
  return r.reason ? `HTTP ${r.httpStatus} (${r.reason})` : `HTTP ${r.httpStatus}`
}

const VIOLATION_KEYS = [
  'unbalanced_journals',
  'orders_captured_twice',
  'paid_without_capture',
  'capture_without_paid',
  'capture_amount_mismatch',
] as const

export async function runLab(deps: LabDeps, only?: string[]): Promise<LabReport> {
  const started = Date.now()
  const labRunId = randomUUID()
  const selected = SCENARIOS.filter((s) => !only || only.includes(s.id))
  const reports: ScenarioReport[] = []

  for (const info of selected) {
    const t0 = Date.now()
    const rec = new Recorder()
    let provider: PaymentProvider = new SimulatorProvider(deps.db, 'https://lab.invalid')
    const ctx: PaymentsContext = { db: deps.db, labRunId, providerFor: () => provider }
    secrets.set(ctx, deps.simulatorSecret)
    const env: ScenarioEnv = {
      ctx,
      rec,
      deps,
      useProvider: (p) => {
        provider = p
      },
      async paidOrder(opts = {}) {
        const checkout = await startCheckout(ctx, {
          idempotencyKey: randomToken(18),
          provider: 'simulator',
          currency: deps.currency,
          callbackUrlFor: () => 'https://lab.invalid/',
          reference: opts.reference,
        })
        if (!checkout.ok) throw new Error(checkout.error)
        if (opts.approve !== false) {
          await deps.db.rpc('sim_set_status', { p_reference: checkout.reference, p_status: 'success' })
        }
        const row = await getSimTransaction(deps.db, checkout.reference)
        if (!row) throw new Error('simulated transaction missing')
        return { reference: checkout.reference, body: simulatorChargeEvent(row) }
      },
    }
    let error: string | undefined
    try {
      await scenarios[info.id]!(env)
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    reports.push({
      ...info,
      steps: rec.steps,
      assertions: rec.assertions,
      passed: !error && rec.assertions.length > 0 && rec.assertions.every((a) => a.passed),
      durationMs: Date.now() - t0,
      error,
    })
  }

  const invariants = await deps.db.rpc<Record<string, number>>('ledger_invariants', { p_lab_run_id: labRunId })
  const invariantViolations = VIOLATION_KEYS.filter((k) => Number(invariants[k]) !== 0)
  return {
    labRunId,
    startedAt: new Date(started).toISOString(),
    durationMs: Date.now() - started,
    passed: reports.every((r) => r.passed) && invariantViolations.length === 0,
    scenarios: reports,
    invariants,
    invariantViolations,
  }
}
