/**
 * Matching a diagram node to a saved log service.
 *
 * The agent stores the exact Docker container, systemd unit or log service on
 * a node when a tool returned it. Older diagrams have no service field, so the
 * node label is matched against the services in the saved snapshot: exact,
 * then punctuation-insensitive, then a single unambiguous substring.
 */
export function matchObservabilityService(
  query: string,
  services: readonly string[],
): string | null {
  const needle = query.trim()
  if (!needle) return null

  const lower = needle.toLowerCase()
  const exact = services.find((service) => service.toLowerCase() === lower)
  if (exact) return exact

  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  const target = normalize(needle)
  if (!target) return null

  const normalized = services.find((service) => normalize(service) === target)
  if (normalized) return normalized

  const partial = services.filter((service) => {
    const value = normalize(service)
    return value.includes(target) || target.includes(value)
  })
  return partial.length === 1 ? (partial[0] ?? null) : null
}
