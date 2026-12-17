import { describe, expect, it } from 'vitest'
import { hmacSha512Hex } from '../lib/crypto'
import {
  parseSignatureHeader,
  signLegacy,
  signV1,
  verifyLegacy,
  verifyPaystackDelivery,
  verifyV1,
} from '../lib/signatures'

const secret = 'whsec_test_secret'
const body = JSON.stringify({ event: 'charge.success', data: { id: 42, reference: 'ref-123456', amount: 10000 } })
const now = 1_766_000_000

describe('Paystack v1 signatures', () => {
  it('accepts a correct signature within the tolerance window', () => {
    expect(verifyV1(body, signV1(body, secret, now), secret, now + 299)).toEqual({ ok: true, timestamp: now })
  })

  it('signs "<t>.<raw body>" with HMAC-SHA512', () => {
    const header = signV1(body, secret, now, 'key_9')
    expect(header).toBe(`t=${now},v1=key_9:${hmacSha512Hex(secret, `${now}.${body}`)}`)
  })

  it('rejects a body changed by even one byte', () => {
    const header = signV1(body, secret, now)
    expect(verifyV1(body.replace('10000', '10001'), header, secret, now)).toEqual({ ok: false, reason: 'signature_mismatch' })
    expect(verifyV1(`${body} `, header, secret, now)).toEqual({ ok: false, reason: 'signature_mismatch' })
  })

  it('rejects the wrong secret', () => {
    expect(verifyV1(body, signV1(body, 'whsec_other', now), secret, now)).toEqual({ ok: false, reason: 'signature_mismatch' })
  })

  it('rejects replays older than five minutes, and timestamps from the future', () => {
    const header = signV1(body, secret, now)
    expect(verifyV1(body, header, secret, now + 301)).toEqual({ ok: false, reason: 'timestamp_out_of_tolerance' })
    expect(verifyV1(body, header, secret, now - 301)).toEqual({ ok: false, reason: 'timestamp_out_of_tolerance' })
  })

  it('cannot be replayed by moving the timestamp, because the timestamp is signed', () => {
    const header = signV1(body, secret, now - 3600).replace(`t=${now - 3600}`, `t=${now}`)
    expect(verifyV1(body, header, secret, now)).toEqual({ ok: false, reason: 'signature_mismatch' })
  })

  it('accepts either signature during secret rotation', () => {
    const oldSig = signV1(body, 'whsec_old', now).split('v1=')[1]
    const newSig = signV1(body, secret, now).split('v1=')[1]
    expect(verifyV1(body, `t=${now},v1=${oldSig},v1=${newSig}`, secret, now).ok).toBe(true)
    expect(verifyV1(body, `t=${now},v1=${oldSig},v1=${newSig}`, 'whsec_old', now).ok).toBe(true)
  })

  it('rejects missing and malformed headers', () => {
    expect(verifyV1(body, null, secret, now)).toEqual({ ok: false, reason: 'missing_signature' })
    expect(parseSignatureHeader('v1=abc')).toBeNull()
    expect(parseSignatureHeader(`t=${now}`)).toBeNull()
    expect(parseSignatureHeader(`t=notanumber,v1=k:${'a'.repeat(128)}`)).toBeNull()
    expect(verifyV1(body, 'garbage', secret, now)).toEqual({ ok: false, reason: 'malformed_signature' })
  })
})

describe('Paystack legacy signatures', () => {
  it('verifies HMAC-SHA512 of the raw body with the secret key', () => {
    expect(verifyLegacy(body, signLegacy(body, 'sk_test_x'), 'sk_test_x')).toEqual({ ok: true })
    expect(verifyLegacy(body, signLegacy(body, 'sk_test_y'), 'sk_test_x').ok).toBe(false)
    expect(verifyLegacy(body, 'zz', 'sk_test_x')).toEqual({ ok: false, reason: 'malformed_signature' })
  })
})

describe('choosing a scheme', () => {
  const base = { rawBody: body, secretKey: 'sk_test_x', nowSeconds: now }

  it('uses v1 when a webhook secret is configured', () => {
    const r = verifyPaystackDelivery({ ...base, webhookSecret: secret, signatureHeader: signV1(body, secret, now), legacyHeader: null })
    expect(r).toEqual({ ok: true, scheme: 'paystack-v1', timestamp: now })
  })

  it('refuses to downgrade to the replayable legacy header when a webhook secret is configured', () => {
    const r = verifyPaystackDelivery({
      ...base,
      webhookSecret: secret,
      signatureHeader: null,
      legacyHeader: signLegacy(body, 'sk_test_x'),
    })
    expect(r).toEqual({ ok: false, reason: 'legacy_scheme_not_allowed' })
  })

  it('falls back to the legacy header only when no webhook secret exists', () => {
    const r = verifyPaystackDelivery({ ...base, webhookSecret: null, signatureHeader: null, legacyHeader: signLegacy(body, 'sk_test_x') })
    expect(r).toEqual({ ok: true, scheme: 'paystack-legacy', timestamp: null })
  })
})
