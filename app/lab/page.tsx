import type { Metadata } from 'next'
import { isDbConfigured } from '@/lib/db'
import { SCENARIOS } from '@/lib/lab'
import { LabRunner } from './runner'

export const metadata: Metadata = {
  title: 'Chaos lab',
  description: 'Nine attacks on a payment webhook pipeline, run live against the real database.',
}

export default function LabPage() {
  return (
    <>
      <h1>Chaos lab</h1>
      <p className="lead">
        Nine things that go wrong with payment webhooks in production, run live against the same code and the same
        database as the checkout. Each run uses its own orders, so it never touches real ones, and checks the ledger
        invariants at the end.
      </p>
      <LabRunner scenarios={SCENARIOS} enabled={isDbConfigured()} />
    </>
  )
}
