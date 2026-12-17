const TONE: Record<string, 'ok' | 'bad' | 'warn' | 'idle'> = {
  paid: 'ok',
  processed: 'ok',
  failed: 'bad',
  flagged: 'bad',
  dead: 'bad',
  pending: 'warn',
  retrying: 'warn',
  received: 'warn',
  processing: 'warn',
  abandoned: 'idle',
}

/** The word carries the meaning; the colour only supports it (WCAG 1.4.1). */
export function StatusBadge({ status }: { status: string }) {
  const label = status.charAt(0).toUpperCase() + status.slice(1)
  return <span className={`badge ${TONE[status] ?? 'idle'}`}>{label}</span>
}
