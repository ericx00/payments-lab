import { hmacSha512Hex, safeEqualHex } from './crypto'

/**
 * Paystack webhook signatures.
 *
 * Current scheme (header `Paystack-Signature`):
 *   t=<unix seconds>,v1=<key id>:<hex HMAC-SHA512 of "<t>.<raw body>" keyed with the whsec_ secret>
 *   During secret rotation Paystack sends two v1 values; either may match.
 *
 * Legacy scheme (header `x-paystack-signature`):
 *   <hex HMAC-SHA512 of the raw body keyed with the secret API key>. No timestamp, so no replay
 *   protection. Accepted only when no webhook signing secret is configured.
 */

export const SIGNATURE_TOLERANCE_SECONDS = 300

export type SignatureCheck =
  | { ok: true; scheme: 'paystack-v1' | 'paystack-legacy' | 'simulator-v1'; timestamp: number | null }
  | { ok: false; reason: SignatureFailure }

export type SignatureFailure =
  | 'missing_signature'
  | 'malformed_signature'
  | 'timestamp_out_of_tolerance'
  | 'signature_mismatch'
  | 'legacy_scheme_not_allowed'

export interface ParsedSignature {
  timestamp: number
  signatures: string[]
}

export function parseSignatureHeader(header: string | null | undefined): ParsedSignature | null {
  if (!header) return null
  let timestamp: number | null = null
  const signatures: string[] = []
  for (const part of header.split(',')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (key === 't') {
      if (!/^\d{1,12}$/.test(value)) return null
      timestamp = Number(value)
    } else if (key === 'v1') {
      const sig = value.slice(value.lastIndexOf(':') + 1)
      if (/^[0-9a-f]{128}$/i.test(sig)) signatures.push(sig)
    }
  }
  if (timestamp === null || signatures.length === 0) return null
  return { timestamp, signatures }
}

export function signV1(rawBody: string, secret: string, timestamp: number, keyId = 'key_1'): string {
  return `t=${timestamp},v1=${keyId}:${hmacSha512Hex(secret, `${timestamp}.${rawBody}`)}`
}

export function verifyV1(
  rawBody: string,
  header: string | null | undefined,
  secret: string,
  nowSeconds: number,
  toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS,
): { ok: true; timestamp: number } | { ok: false; reason: SignatureFailure } {
  if (!header) return { ok: false, reason: 'missing_signature' }
  const parsed = parseSignatureHeader(header)
  if (!parsed) return { ok: false, reason: 'malformed_signature' }
  // Check the signature before the clock, so a forged header learns nothing from the reply.
  const expected = hmacSha512Hex(secret, `${parsed.timestamp}.${rawBody}`)
  let matched = false
  for (const candidate of parsed.signatures) {
    // Compare every candidate; do not short-circuit, so timing does not reveal which one matched.
    if (safeEqualHex(candidate, expected)) matched = true
  }
  if (!matched) return { ok: false, reason: 'signature_mismatch' }
  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) {
    return { ok: false, reason: 'timestamp_out_of_tolerance' }
  }
  return { ok: true, timestamp: parsed.timestamp }
}

export function signLegacy(rawBody: string, secretKey: string): string {
  return hmacSha512Hex(secretKey, rawBody)
}

export function verifyLegacy(
  rawBody: string,
  header: string | null | undefined,
  secretKey: string,
): { ok: true } | { ok: false; reason: SignatureFailure } {
  if (!header) return { ok: false, reason: 'missing_signature' }
  const value = header.trim()
  if (!/^[0-9a-f]{128}$/i.test(value)) return { ok: false, reason: 'malformed_signature' }
  return safeEqualHex(value, hmacSha512Hex(secretKey, rawBody))
    ? { ok: true }
    : { ok: false, reason: 'signature_mismatch' }
}

/**
 * Decide whether a Paystack delivery is authentic.
 * If a webhook signing secret is configured, only the timestamped v1 scheme is accepted: allowing
 * a fallback to the legacy header would let an attacker downgrade to the replayable scheme.
 */
export function verifyPaystackDelivery(input: {
  rawBody: string
  signatureHeader: string | null
  legacyHeader: string | null
  webhookSecret: string | null
  secretKey: string
  nowSeconds: number
}): SignatureCheck {
  if (input.webhookSecret) {
    if (!input.signatureHeader && input.legacyHeader) {
      return { ok: false, reason: 'legacy_scheme_not_allowed' }
    }
    const v1 = verifyV1(input.rawBody, input.signatureHeader, input.webhookSecret, input.nowSeconds)
    return v1.ok ? { ok: true, scheme: 'paystack-v1', timestamp: v1.timestamp } : v1
  }
  const legacy = verifyLegacy(input.rawBody, input.legacyHeader, input.secretKey)
  return legacy.ok ? { ok: true, scheme: 'paystack-legacy', timestamp: null } : legacy
}
