import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import Link from 'next/link'
import { REPO_URL } from '@/lib/format'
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
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#151a1f' },
  ],
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Reading headers makes every page render per request, which the CSP nonce requires.
  await headers()
  return (
    <html lang="en-KE">
      <body>
        <a className="skip-link" href="#main">
          Skip to main content
        </a>
        <header className="site-header">
          <div className="wrap">
            <Link className="brand" href="/">
              <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true" focusable="false">
                <rect width="32" height="32" rx="7" fill="var(--accent)" />
                <path
                  d="M9 22V10h7.5a4.5 4.5 0 0 1 0 9H13"
                  fill="none"
                  stroke="var(--accent-text)"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              Payments Lab
              <span className="mode-pill">Test mode</span>
            </Link>
            <Nav />
          </div>
        </header>
        <main id="main" className="wrap" tabIndex={-1}>
          {children}
        </main>
        <footer className="site-footer">
          <div className="wrap">
            <div>
              <p>
                <strong>Privacy.</strong> This demo collects no personal data. Every buyer gets a made-up example.com
                address, IP addresses are kept only as a keyed hash for rate limiting, and Paystack runs in test mode,
                so no real money moves.
              </p>
              <p>Built by Erick Muteti. MIT licensed.</p>
            </div>
            <ul className="footer-links" aria-label="Project links">
              <li>
                <a href={REPO_URL} rel="noopener noreferrer">
                  Source code
                </a>
              </li>
              <li>
                <a href={`${REPO_URL}#readme`} rel="noopener noreferrer">
                  How it works
                </a>
              </li>
              <li>
                <a href={`${REPO_URL}/actions`} rel="noopener noreferrer">
                  Test runs
                </a>
              </li>
            </ul>
          </div>
        </footer>
      </body>
    </html>
  )
}
