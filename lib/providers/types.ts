export type ProviderName = 'paystack' | 'simulator'

export interface InitializeInput {
  reference: string
  email: string
  amount: number
  currency: string
  callbackUrl: string
}

/** What the provider says about a transaction when we ask it directly (never trust the webhook body). */
export interface ProviderTransaction {
  status: 'success' | 'failed' | 'abandoned' | 'pending' | 'not_found'
  amount: number | null
  currency: string | null
  providerTxnId: string | null
  gatewayResponse: string | null
}

export interface PaymentProvider {
  readonly name: ProviderName
  initialize(input: InitializeInput): Promise<{ authorizationUrl: string }>
  verify(reference: string): Promise<ProviderTransaction>
}

/** A failure worth retrying later (timeouts, 5xx, rate limits), as opposed to a definite answer. */
export class ProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderUnavailableError'
  }
}
