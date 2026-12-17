import pg from 'pg'
import type { Db } from './db'

/**
 * Plain-Postgres implementation of Db, for local development (DATABASE_URL) and the test suite.
 * It calls the same SQL functions the Supabase client calls, using named arguments.
 */
export class PgDb implements Db {
  constructor(readonly pool: pg.Pool) {}

  async rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
    if (!/^[a-z_]+$/.test(fn)) throw new Error(`bad function name ${fn}`)
    const keys = Object.keys(args)
    for (const k of keys) if (!/^p_[a-z_]+$/.test(k)) throw new Error(`bad argument name ${k}`)
    const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`
    const values = keys.map((k) => {
      const v = args[k]
      return v !== null && typeof v === 'object' ? JSON.stringify(v) : v
    })
    const { rows } = await this.pool.query(sql, values)
    return rows[0].r as T
  }
}

export function makePgPool(connectionString: string, max = 10): pg.Pool {
  // int8 arrives as a string by default; PostgREST returns numbers, so match it.
  pg.types.setTypeParser(20, (v) => Number(v))
  return new pg.Pool({ connectionString, max })
}
