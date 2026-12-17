import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { Nav } from './nav'
import './globals.css'

export const metadata: Metadata = {
  title: { default: 'Payments Lab: payments that never double-charge', template: '%s | Payments Lab' },
  description:
    'A Paystack test-mode checkout with signed webhooks, server-side verification, idempotency keys, an append-only double-entry ledger and a chaos lab that attacks it.',
}

export const viewport: Viewport = {
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fafaf9' },
    { media: '(prefers-color-scheme: dark)', color: '#0c0a09' },
  ],
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading headers makes every page render per request, which the CSP nonce requires.
  await headers()
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">
          Skip to main content
        </a>
        <header className="site-header">
          <div className="wrap">
            <Link className="brand" href="/">
              Payments Lab
            </Link>
            <Nav />
          </div>
        </header>
        <main id="main" className="wrap" tabIndex={-1}>
          {children}
        </main>
        <footer className="site-footer">
          <div className="wrap">
            <p>
              Privacy: this demo collects no personal data. Every buyer gets a made-up example.com address, IP
              addresses are only kept as a keyed hash for rate limiting, and Paystack runs in test mode, so no real
              money moves.
            </p>
            <p>Built by Erick Muteti. MIT licensed.</p>
          </div>
        </footer>
      </body>
    </html>
  )
}
