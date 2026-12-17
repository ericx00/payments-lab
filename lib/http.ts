import { hmacSha512Hex } from './crypto'
import type { Db } from './db'
import { readConfig } from './env'

/** Same-origin check for state-changing form and JSON posts (a CSRF guard that needs no cookie). */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return false
  if (!origin) return site === 'same-origin'
  try {
    const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** A keyed hash of the client IP. The raw address is never stored. */
export function clientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  const ip = forwarded || request.headers.get('x-real-ip') || 'unknown'
  const salt = readConfig().supabaseSecretKey ?? process.env.DATABASE_URL ?? 'local'
  return hmacSha512Hex(salt, `ip:${ip}`).slice(0, 32)
}

export async function withinLimit(db: Db, bucket: string, limit: number, windowSeconds: number): Promise<boolean> {
  return db.rpc<boolean>('rate_limit_hit', { p_bucket: bucket, p_limit: limit, p_window_seconds: windowSeconds })
}

export function seeOther(request: Request, path: string): Response {
  return new Response(null, { status: 303, headers: { Location: new URL(path, request.url).toString() } })
}

export function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}
