import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export function hmacSha512Hex(key: string, message: string | Buffer): string {
  return createHmac('sha512', key).update(message).digest('hex')
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** Constant-time comparison of two hex strings. Different lengths fail without leaking timing. */
export function safeEqualHex(a: string, b: string): boolean {
  if (!/^[0-9a-f]*$/i.test(a) || !/^[0-9a-f]*$/i.test(b)) return false
  const ab = Buffer.from(a.toLowerCase(), 'hex')
  const bb = Buffer.from(b.toLowerCase(), 'hex')
  if (ab.length === 0 || ab.length !== bb.length) return false
  return timingSafeEqual(ab, bb)
}

export function randomToken(bytes = 16): string {
  return randomBytes(bytes).toString('base64url')
}

/** A Paystack-safe transaction reference: only [A-Za-z0-9.=-]. */
export function newReference(prefix = 'pl'): string {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
}

/** Stable JSON (sorted keys) so the same request always hashes the same way. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
}

export function requestHash(value: unknown): string {
  return sha256Hex(stableStringify(value))
}
