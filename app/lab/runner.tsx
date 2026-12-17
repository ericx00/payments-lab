'use client'

import { useRef, useState } from 'react'
import type { LabReport, ScenarioInfo, ScenarioReport } from '@/lib/lab'

type State =
  | { kind: 'idle' }
  | { kind: 'running'; only: string | null }
  | { kind: 'done'; report: LabReport; only: string | null }
  | { kind: 'error'; message: string }

const ERRORS: Record<string, string> = {
  rate_limited: 'Too many lab runs from your connection in the last minute. Wait a minute, then try again.',
  not_configured: 'This deployment has no database configured yet.',
}

export function LabRunner({
  scenarios,
  enabled,
  testsUrl,
}: {
  scenarios: ScenarioInfo[]
  enabled: boolean
  testsUrl: string
}) {
  const [state, setState] = useState<State>({ kind: 'idle' })
  // Keep the last result of every scenario, so running one does not wipe the others.
  const [results, setResults] = useState<Record<string, ScenarioReport>>({})
  const summaryRef = useRef<HTMLDivElement>(null)

  async function run(only: string | null) {
    setState({ kind: 'running', only })
    try {
      const res = await fetch('/api/lab/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(only ? { scenario: only } : {}),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(ERRORS[body.error] ?? 'The lab run failed. Try again.')
      const report = body as LabReport
      setResults((prev) => ({ ...prev, ...Object.fromEntries(report.scenarios.map((s) => [s.id, s])) }))
      setState({ kind: 'done', report, only })
      if (!only) summaryRef.current?.focus()
    } catch (err) {
      setState({ kind: 'error', message: err instanceof Error ? err.message : 'The lab run failed. Try again.' })
    }
  }

  const busy = state.kind === 'running'
  const report = state.kind === 'done' && !state.only ? state.report : null
  const failedCount = report ? report.scenarios.filter((s) => !s.passed).length : 0

  return (
    <>
      <section className="card" aria-labelledby="run-heading">
        <div className="run-panel">
          <div>
            <h2 id="run-heading">Run every attack</h2>
            {enabled ? (
              <p className="muted">
                Takes a few seconds. Each run creates its own throwaway orders and checks the ledger at the end.
              </p>
            ) : (
              <p className="muted">
                The lab is paused because this deployment has no database key yet. The same {scenarios.length}{' '}
                scenarios run in the automated tests on every push:{' '}
                <a href={testsUrl} rel="noopener noreferrer">
                  see the test runs on GitHub
                </a>
                .
              </p>
            )}
          </div>
          {enabled ? (
            <button className="button" type="button" onClick={() => run(null)} aria-busy={busy || undefined} disabled={busy}>
              {busy && !state.only ? <span className="spinner" aria-hidden="true" /> : null}
              {busy && !state.only ? 'Running all scenarios' : `Run all ${scenarios.length} scenarios`}
            </button>
          ) : (
            <span className="badge idle">Lab paused</span>
          )}
        </div>
        <noscript>
          <div className="notice after-stack">
            <p>The lab needs JavaScript to show results. The same scenarios run in the test suite on GitHub.</p>
          </div>
        </noscript>

        <div aria-live="polite" role="status" ref={summaryRef} tabIndex={-1}>
          {state.kind === 'running' ? (
            <p className="after-stack">{state.only ? 'Running one scenario.' : `Running all ${scenarios.length} scenarios.`}</p>
          ) : null}
          {state.kind === 'error' ? (
            <div className="notice error after-stack">
              <p>{state.message}</p>
            </div>
          ) : null}
          {state.kind === 'done' && state.only ? (
            <p className="after-stack">
              {results[state.only]?.passed ? 'Scenario passed.' : 'Scenario failed.'} Ledger invariants{' '}
              {state.report.invariantViolations.length === 0 ? 'hold.' : 'broken.'}
            </p>
          ) : null}
          {report ? (
            <div className="scoreboard">
              <p className="verdict">
                <span className={report.passed ? 'badge ok' : 'badge bad'}>{report.passed ? 'Passed' : 'Failed'}</span>
                {report.passed
                  ? `${report.scenarios.length} of ${report.scenarios.length} attacks stopped`
                  : `${failedCount} of ${report.scenarios.length} attacks got through`}
              </p>
              <dl className="stats">
                <div>
                  <dt>Attacks stopped</dt>
                  <dd>
                    {report.scenarios.length - failedCount} / {report.scenarios.length}
                  </dd>
                </div>
                <div>
                  <dt>Invariants broken</dt>
                  <dd>{report.invariantViolations.length}</dd>
                </div>
                <div>
                  <dt>Orders created</dt>
                  <dd>{report.invariants.orders ?? 0}</dd>
                </div>
                <div>
                  <dt>Captures written</dt>
                  <dd>{report.invariants.captures ?? 0}</dd>
                </div>
                <div>
                  <dt>Time taken</dt>
                  <dd>{(report.durationMs / 1000).toFixed(1)} s</dd>
                </div>
              </dl>
              {report.invariantViolations.length ? (
                <p className="fail">Broken invariants: {report.invariantViolations.join(', ')}.</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      <section className="section" aria-labelledby="scenarios-heading">
        <div className="section-head">
          <h2 id="scenarios-heading">The {scenarios.length} attacks</h2>
          <p>Open a result to see each step the attack took and every check that ran afterwards.</p>
        </div>
        <ol className="scenario-grid">
          {scenarios.map((s, i) => {
            const result = results[s.id]
            const running = busy && (!state.only || state.only === s.id)
            return (
              <li key={s.id}>
                <article className="card scenario" aria-labelledby={`sc-${s.id}`}>
                  <div className="card-head">
                    <h3 id={`sc-${s.id}`}>
                      <span className="index">Attack {String(i + 1).padStart(2, '0')}</span>
                      {s.title}
                    </h3>
                    {running ? (
                      <span className="badge warn">Running</span>
                    ) : result ? (
                      <span className={result.passed ? 'badge ok' : 'badge bad'}>{result.passed ? 'Stopped' : 'Got through'}</span>
                    ) : (
                      <span className="badge idle">Not run</span>
                    )}
                  </div>
                  <dl>
                    <dt>Attack</dt>
                    <dd>{s.attack}</dd>
                    <dt>Defence</dt>
                    <dd>{s.defence}</dd>
                  </dl>
                  {result ? (
                    <details>
                      <summary>
                        What happened ({result.assertions.filter((a) => a.passed).length} of {result.assertions.length} checks
                        passed, {result.durationMs} ms)
                      </summary>
                      <h4>Steps</h4>
                      <ol>
                        {result.steps.map((step, n) => (
                          <li key={`s${n}`}>{step}</li>
                        ))}
                      </ol>
                      <h4>Checks</h4>
                      <ul className="checks">
                        {result.assertions.map((a, n) => (
                          <li key={`a${n}`}>
                            <strong className={a.passed ? 'pass' : 'fail'}>{a.passed ? 'Pass' : 'Fail'}</strong>
                            <span>
                              {a.name} <span className="muted">({a.detail})</span>
                            </span>
                          </li>
                        ))}
                      </ul>
                      {result.error ? <p className="fail">Error: {result.error}</p> : null}
                    </details>
                  ) : null}
                  {enabled ? (
                    <div className="scenario-foot">
                      <button
                        className="button secondary small"
                        type="button"
                        onClick={() => run(s.id)}
                        disabled={busy}
                        aria-describedby={`sc-${s.id}`}
                      >
                        {running && state.only === s.id ? 'Running' : 'Run this attack'}
                      </button>
                    </div>
                  ) : null}
                </article>
              </li>
            )
          })}
        </ol>
      </section>
    </>
  )
}
