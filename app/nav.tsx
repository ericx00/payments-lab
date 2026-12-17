'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { REPO_URL } from '@/lib/format'

const links = [
  { href: '/', label: 'Checkout' },
  { href: '/lab', label: 'Chaos lab' },
]

export function Nav() {
  const pathname = usePathname()
  return (
    <nav className="nav" aria-label="Main">
      <ul>
        {links.map((l) => (
          <li key={l.href}>
            <Link href={l.href} aria-current={pathname === l.href ? 'page' : undefined}>
              {l.label}
            </Link>
          </li>
        ))}
        <li>
          <a href={REPO_URL} rel="noopener noreferrer">
            Source on GitHub
          </a>
        </li>
      </ul>
    </nav>
  )
}
