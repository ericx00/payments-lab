import { readFileSync } from 'node:fs'
import pg from 'pg'
import { adminUrl, testDbUrl, TEST_DB_NAME } from './pg-db'

/** Fresh database per test run, built from the real migration. */
export default async function setup() {
  const admin = new pg.Client({ connectionString: adminUrl() })
  await admin.connect()
  await admin.query(`drop database if exists ${TEST_DB_NAME} with (force)`)
  await admin.query(`create database ${TEST_DB_NAME}`)
  await admin.end()

  const db = new pg.Client({ connectionString: testDbUrl() })
  await db.connect()
  await db.query(readFileSync(new URL('../../supabase/migrations/0001_payments_lab.sql', import.meta.url), 'utf8'))
  await db.end()
}
