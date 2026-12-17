export function money(amountInSubunits: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-KE', { style: 'currency', currency }).format(amountInSubunits / 100)
  } catch {
    return `${currency} ${(amountInSubunits / 100).toFixed(2)}`
  }
}

export function when(iso: string | null | undefined): string {
  if (!iso) return ''
  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'UTC',
  }).format(new Date(iso)) + ' UTC'
}

export const REPO_URL = 'https://github.com/ericx00/payments-lab'
