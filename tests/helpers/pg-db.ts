import type pg from 'pg'
import { makePgPool } from '../../lib/db-pg'

export { PgDb } from '../../lib/db-pg'

export const TEST_DB_NAME = 'payments_lab_test'

export function adminUrl(): string {
  return process.env.TEST_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/postgres'
}

export function testDbUrl(): string {
  const url = new URL(adminUrl())
  url.pathname = `/${TEST_DB_NAME}`
  return url.toString()
}

export function makePool(): pg.Pool {
  return makePgPool(testDbUrl(), 30)
}
