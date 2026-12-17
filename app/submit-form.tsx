'use client'

import { useEffect, useState } from 'react'

/**
 * A plain HTML POST form (it works without JavaScript) whose button shows a pressed,
 * busy state the moment it is submitted, so a buyer sees feedback at once and is not
 * tempted to click again. The idempotency key already makes a second click harmless.
 */
export function SubmitForm({
  action,
  fields,
  label,
  pendingLabel,
  variant = 'primary',
}: {
  action: string
  fields: Record<string, string>
  label: string
  pendingLabel: string
  variant?: 'primary' | 'secondary' | 'danger'
}) {
  const [pending, setPending] = useState(false)

  useEffect(() => {
    // Coming back with the browser's Back button restores the page from cache: reset the button.
    const reset = (e: PageTransitionEvent) => {
      if (e.persisted) setPending(false)
    }
    window.addEventListener('pageshow', reset)
    return () => window.removeEventListener('pageshow', reset)
  }, [])

  const className = variant === 'primary' ? 'button' : `button ${variant}`
  return (
    <form
      method="post"
      action={action}
      onSubmit={(e) => {
        if (pending) e.preventDefault()
        else setPending(true)
      }}
    >
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <button className={className} type="submit" aria-busy={pending || undefined}>
        {pending ? <span className="spinner" aria-hidden="true" /> : null}
        {pending ? pendingLabel : label}
      </button>
    </form>
  )
}
