import type { Metadata } from 'next'
import { isDbConfigured } from '@/lib/db'
import { SCENARIOS } from '@/lib/lab'
import { REPO_URL } from '@/lib/format'
import { LabRunner } from './runner'

export const metadata: Metadata = {
  title: 'Chaos lab',
  description: `${SCENARIOS.length} attacks on a payment webhook pipeline, run live against the real database.`,
}

export default function LabPage() {
  return (
    <>
      <h1>Chaos lab</h1>
      <p className="lead">
        {SCENARIOS.length} things that go wrong with payment webhooks in production, run live against the same code
        and the same database as the checkout. Each run uses its own orders, so it never touches real ones, and checks
        the ledger invariants at the end.
      </p>
      <LabRunner scenarios={SCENARIOS} enabled={isDbConfigured()} testsUrl={`${REPO_URL}/actions`} />
    </>
  )
}
