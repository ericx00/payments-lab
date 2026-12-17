import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { readConfig } from './env'
import { makePgPool, PgDb } from './db-pg'

/**
 * Every write goes through a Postgres function (see supabase/migrations). The app never builds
 * SQL, so the money rules live in one place and run inside a transaction. Tests swap in a
 * plain `pg` implementation of this same interface and run the very same SQL functions.
 */
export interface Db {
  rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T>
}

export class DbNotConfiguredError extends Error {
  constructor() {
    super('Database is not configured: set SUPABASE_URL and SUPABASE_SECRET_KEY')
  }
}

class SupabaseDb implements Db {
  constructor(private readonly client: SupabaseClient) {}

  async rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    const { data, error } = await this.client.rpc(fn, args)
    if (error) throw new Error(`${fn} failed: ${error.message}`)
    return data as T
  }
}

let cached: Db | null = null

export function getDb(): Db {
  if (cached) return cached
  // Local development without Supabase: point DATABASE_URL at any Postgres with the migration applied.
  const databaseUrl = process.env.DATABASE_URL?.trim()
  if (databaseUrl) {
    cached = new PgDb(makePgPool(databaseUrl))
    return cached
  }
  const { supabaseUrl, supabaseSecretKey } = readConfig()
  if (!supabaseUrl || !supabaseSecretKey) throw new DbNotConfiguredError()
  cached = new SupabaseDb(
    createClient(supabaseUrl, supabaseSecretKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
    }),
  )
  return cached
}

export function isDbConfigured(): boolean {
  if (process.env.DATABASE_URL?.trim()) return true
  const { supabaseUrl, supabaseSecretKey } = readConfig()
  return Boolean(supabaseUrl && supabaseSecretKey)
}
