type Props = {
  label: string
  value: string | number
  hint?: string
  tone?: 'default' | 'accent' | 'warn'
}

export function StatCard({ label, value, hint, tone = 'default' }: Props) {
  return (
    <article className={`stat ${tone}`}>
      <span className="stat-label">{label}</span>
      <strong className="stat-value">{value}</strong>
      {hint ? <span className="stat-hint">{hint}</span> : null}
    </article>
  )
}
