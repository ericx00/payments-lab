'use client'

import { useState } from 'react'
import type { LabReport, ScenarioInfo } from '@/lib/lab'

type State = { kind: 'idle' } | { kind: 'running'; label: string } | { kind: 'done'; report: LabReport } | { kind: 'error'; message: string }

const ERRORS: Record<string, string> = {
  rate_limited: 'Too many lab runs from your connection in the last minute. Try again shortly.',
  not_configured: 'This deployment has no database configured yet.',
}

export function LabRunner({ scenarios, enabled }: { scenarios: ScenarioInfo[]; enabled: boolean }) {
  const [state, setState] = useState<State>({ kind: 'idle' })

  async function run(scenario?: string) {
    setState({ kind: 'running', label: scenario ? 'Running one scenario' : 'Running all nine scenarios' })
    try {
      const res = await fetch('/api/lab/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(scenario ? { scenario } : {}),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(ERRORS[body.error] ?? 'The lab run failed. Try again.')
      setState({ kind: 'done', report: body as LabReport })
    } catch (err) {
      setState({ kind: 'error', message: err instanceof Error ? err.message : 'The lab run failed.' })
    }
  }

  const report = state.kind === 'done' ? state.report : null
  const busy = state.kind === 'running'

  return (
    <>
      <div className="actions">
        <button className="button" type="button" onClick={() => run()} disabled={!enabled || busy}>
          Run all scenarios
        </button>
      </div>
      <noscript>
        <p className="notice">The lab needs JavaScript to show results. The same scenarios run in the test suite on GitHub.</p>
      </noscript>

      <div aria-live="polite" role="status">
        {state.kind === 'running' ? <p>{state.label}...</p> : null}
        {state.kind === 'error' ? <p className="notice error">{state.message}</p> : null}
        {report ? (
          <p className={report.passed ? 'pass' : 'fail'}>
            {report.passed
              ? `Passed: ${report.scenarios.length} of ${report.scenarios.length} scenarios, all ledger invariants hold.`
              : `Failed: ${report.scenarios.filter((s) => !s.passed).length} scenario(s) failed${
                  report.invariantViolations.length ? `, invariants broken: ${report.invariantViolations.join(', ')}` : ''
                }.`}{' '}
            <span className="muted">
              {report.durationMs} ms, {report.invariants.orders} orders, {report.invariants.captures} captures.
            </span>
          </p>
        ) : null}
      </div>

      <h2>Scenarios</h2>
      {scenarios.map((s) => {
        const result = report?.scenarios.find((r) => r.id === s.id)
        return (
          <section key={s.id} className="card scenario" aria-labelledby={`sc-${s.id}`}>
            <h3 id={`sc-${s.id}`}>
              {s.title}
              {result ? (
                <span className={result.passed ? 'pass' : 'fail'}>{result.passed ? ' (passed)' : ' (failed)'}</span>
              ) : null}
            </h3>
            <p>
              <strong>Attack:</strong> {s.attack}
            </p>
            <p>
              <strong>Defence:</strong> {s.defence}
            </p>
            {result ? (
              <details>
                <summary>What happened ({result.durationMs} ms)</summary>
                <ul>
                  {result.steps.map((step, i) => (
                    <li key={`s${i}`}>{step}</li>
                  ))}
                </ul>
                <ul>
                  {result.assertions.map((a, i) => (
                    <li key={`a${i}`}>
                      <span className={a.passed ? 'pass' : 'fail'}>{a.passed ? 'Pass' : 'Fail'}:</span> {a.name}{' '}
                      <span className="muted">({a.detail})</span>
                    </li>
                  ))}
                </ul>
                {result.error ? <p className="fail">Error: {result.error}</p> : null}
              </details>
            ) : null}
            <button className="button secondary" type="button" onClick={() => run(s.id)} disabled={!enabled || busy} aria-describedby={`sc-${s.id}`}>
              Run this scenario
            </button>
          </section>
        )
      })}
    </>
  )
}
