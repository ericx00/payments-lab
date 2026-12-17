import { ProviderUnavailableError, type InitializeInput, type PaymentProvider, type ProviderTransaction } from './types'

const API = 'https://api.paystack.co'
const TIMEOUT_MS = 8_000

interface PaystackEnvelope<T> {
  status: boolean
  message: string
  data: T
}

export class PaystackProvider implements PaymentProvider {
  readonly name = 'paystack' as const

  constructor(
    private readonly secretKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(path: string, init: RequestInit = {}): Promise<{ httpStatus: number; body: PaystackEnvelope<T> | null }> {
    let res: Response
    try {
      res = await this.fetchImpl(`${API}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: 'no-store',
      })
    } catch (err) {
      throw new ProviderUnavailableError(`Paystack request failed: ${(err as Error).name}`)
    }
    if (res.status === 429 || res.status >= 500) {
      throw new ProviderUnavailableError(`Paystack returned HTTP ${res.status}`)
    }
    const body = (await res.json().catch(() => null)) as PaystackEnvelope<T> | null
    return { httpStatus: res.status, body }
  }

  async initialize(input: InitializeInput): Promise<{ authorizationUrl: string }> {
    const { httpStatus, body } = await this.call<{ authorization_url: string; reference: string }>(
      '/transaction/initialize',
      {
        method: 'POST',
        body: JSON.stringify({
          email: input.email,
          amount: String(input.amount),
          currency: input.currency,
          reference: input.reference,
          callback_url: input.callbackUrl,
          channels: ['card', 'mobile_money', 'bank_transfer'],
          metadata: { app: 'payments-lab' },
        }),
      },
    )
    const url = body?.data?.authorization_url
    if (httpStatus !== 200 || !body?.status || typeof url !== 'string' || !url.startsWith('https://checkout.paystack.com/')) {
      throw new Error(`Paystack could not start the checkout: ${body?.message ?? `HTTP ${httpStatus}`}`)
    }
    return { authorizationUrl: url }
  }

  async verify(reference: string): Promise<ProviderTransaction> {
    const { httpStatus, body } = await this.call<{
      id: number | string
      status: string
      amount: number
      currency: string
      gateway_response: string | null
    }>(`/transaction/verify/${encodeURIComponent(reference)}`)

    if (httpStatus === 404 || (httpStatus === 400 && body?.status === false)) {
      return { status: 'not_found', amount: null, currency: null, providerTxnId: null, gatewayResponse: body?.message ?? null }
    }
    if (httpStatus !== 200 || !body?.status || !body.data) {
      throw new ProviderUnavailableError(`Paystack verify returned HTTP ${httpStatus}`)
    }
    const d = body.data
    return {
      status: mapPaystackStatus(d.status),
      amount: Number.isSafeInteger(d.amount) ? d.amount : null,
      currency: typeof d.currency === 'string' ? d.currency.toUpperCase() : null,
      providerTxnId: d.id === undefined || d.id === null ? null : String(d.id),
      gatewayResponse: d.gateway_response ?? null,
    }
  }
}

export function mapPaystackStatus(status: string): ProviderTransaction['status'] {
  switch (status) {
    case 'success':
      return 'success'
    case 'failed':
    case 'reversed':
      return 'failed'
    case 'abandoned':
      return 'abandoned'
    default:
      // ongoing, pending, processing, queued: not final yet.
      return 'pending'
  }
}
