import { describe, expect, it, vi } from 'vitest'
import { paystackMode, readConfig } from '../lib/env'
import { mapPaystackStatus, PaystackProvider } from '../lib/providers/paystack'
import { ProviderUnavailableError } from '../lib/providers/types'

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('configuration', () => {
  it('refuses live keys so the demo can never move real money', () => {
    expect(paystackMode('sk_live_abc', null)).toEqual({ enabled: false, reason: 'live_key_refused' })
    expect(paystackMode('rk_live_abc', null)).toEqual({ enabled: false, reason: 'live_key_refused' })
    expect(paystackMode('sk_test_abc', 'whsec_x')).toEqual({ enabled: true, secretKey: 'sk_test_abc', webhookSecret: 'whsec_x' })
    expect(paystackMode('rk_test_abc', null).enabled).toBe(true)
    expect(paystackMode(null, null)).toEqual({ enabled: false, reason: 'not_configured' })
  })

  it('defaults to KES and ignores a malformed currency', () => {
    expect(readConfig({ NODE_ENV: 'test' } as NodeJS.ProcessEnv).currency).toBe('KES')
    expect(readConfig({ NODE_ENV: 'test', PAYSTACK_CURRENCY: 'ngn' } as NodeJS.ProcessEnv).currency).toBe('NGN')
    expect(readConfig({ NODE_ENV: 'test', PAYSTACK_CURRENCY: 'KES;drop' } as NodeJS.ProcessEnv).currency).toBe('KES')
  })
})

describe('PaystackProvider', () => {
  it('initialises with the amount in subunits, our reference and the callback URL', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, { status: true, message: 'ok', data: { authorization_url: 'https://checkout.paystack.com/abc', reference: 'r' } }),
    )
    const p = new PaystackProvider('sk_test_x', fetchMock as unknown as typeof fetch)
    const r = await p.initialize({ reference: 'pl-123456', email: 'buyer@example.com', amount: 10000, currency: 'KES', callbackUrl: 'https://app.test/orders/pl-123456' })
    expect(r.authorizationUrl).toBe('https://checkout.paystack.com/abc')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.paystack.co/transaction/initialize')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk_test_x')
    expect(JSON.parse(init.body as string)).toMatchObject({ amount: '10000', currency: 'KES', reference: 'pl-123456' })
  })

  it('refuses to redirect a buyer anywhere but Paystack checkout', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { status: true, message: 'ok', data: { authorization_url: 'https://evil.example/pay' } }))
    const p = new PaystackProvider('sk_test_x', fetchMock as unknown as typeof fetch)
    await expect(p.initialize({ reference: 'pl-123456', email: 'b@example.com', amount: 1, currency: 'KES', callbackUrl: 'x' })).rejects.toThrow()
  })

  it('maps verify responses', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, { status: true, message: 'ok', data: { id: 4099260516, status: 'success', amount: 10000, currency: 'kes', gateway_response: 'Approved' } }),
    )
    const p = new PaystackProvider('sk_test_x', fetchMock as unknown as typeof fetch)
    expect(await p.verify('pl-123456')).toEqual({
      status: 'success',
      amount: 10000,
      currency: 'KES',
      providerTxnId: '4099260516',
      gatewayResponse: 'Approved',
    })
  })

  it('treats 5xx, 429 and network errors as retryable', async () => {
    for (const make of [() => jsonResponse(503, {}), () => jsonResponse(429, {}), () => { throw new TypeError('fetch failed') }]) {
      const p = new PaystackProvider('sk_test_x', vi.fn(async () => make()) as unknown as typeof fetch)
      await expect(p.verify('pl-123456')).rejects.toBeInstanceOf(ProviderUnavailableError)
    }
  })

  it('reports an unknown reference as not found rather than retrying forever', async () => {
    const p = new PaystackProvider('sk_test_x', vi.fn(async () => jsonResponse(400, { status: false, message: 'Transaction reference not found' })) as unknown as typeof fetch)
    expect((await p.verify('pl-123456')).status).toBe('not_found')
  })

  it('only treats "success" as paid', () => {
    expect(mapPaystackStatus('success')).toBe('success')
    expect(mapPaystackStatus('reversed')).toBe('failed')
    for (const s of ['ongoing', 'pending', 'processing', 'queued']) expect(mapPaystackStatus(s)).toBe('pending')
  })
})
