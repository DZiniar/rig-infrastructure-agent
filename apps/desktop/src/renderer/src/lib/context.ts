import type { TokenUsage } from '@rig/shared'

/**
 * Fallback when the agent does not report a limit. The service sends
 * `AGENT_CONTEXT_WINDOW` with its health payload, so this only covers an older
 * agent build.
 */
export const DEFAULT_CONTEXT_WINDOW = 128_000

export type ContextLevel = 'ok' | 'warn' | 'danger'

export type ContextUsage = {
  /** Tokens the next request will carry: the last run's input and output. */
  used: number
  /** Context limit of the active model, in tokens. */
  limit: number
  /** Share of the limit used, 0–100 with one decimal. */
  percent: number
  remaining: number
  level: ContextLevel
}

/** Share of the context window used, with a readable tone for the meter. */
export function contextUsage(used: number, limit?: number | null): ContextUsage {
  const safeLimit =
    typeof limit === 'number' && Number.isFinite(limit) && limit > 0
      ? Math.round(limit)
      : DEFAULT_CONTEXT_WINDOW
  const safeUsed =
    typeof used === 'number' && Number.isFinite(used) && used > 0
      ? Math.round(used)
      : 0
  const percent = Math.min(
    Math.round((safeUsed / safeLimit) * 1000) / 10,
    100,
  )

  return {
    used: safeUsed,
    limit: safeLimit,
    percent,
    remaining: Math.max(safeLimit - safeUsed, 0),
    level: percent >= 90 ? 'danger' : percent >= 75 ? 'warn' : 'ok',
  }
}

/**
 * Context carried into the next turn. Input tokens of the newest finished run
 * already include the whole thread; its answer is part of the next prompt too.
 * A compaction run measured the old, long thread, so its usage says nothing
 * about the shortened prompt: the meter reads zero until the next answer.
 */
export function contextTokens(
  messages: Array<{
    role: 'user' | 'assistant'
    usage?: TokenUsage
    compact?: boolean
  }>,
): number {
  let start = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.compact) {
      start = index + 1
      break
    }
  }

  for (let index = messages.length - 1; index >= start; index -= 1) {
    const message = messages[index]
    if (message?.role === 'assistant' && message.usage) {
      return message.usage.inputTokens + message.usage.outputTokens
    }
  }
  return 0
}

/** Messages one request may carry; the desktop drops the oldest. */
export const HISTORY_LIMIT = 20

/**
 * The thread sent with the next prompt. After `/compact` it starts at the
 * newest briefing instead of the whole transcript, so the agent keeps the
 * summary and the turns that came after it.
 */
export function conversationHistory(
  messages: ReadonlyArray<{
    role: 'user' | 'assistant'
    content: string
    compact?: boolean
  }>,
): { role: 'user' | 'assistant'; content: string }[] {
  const usable = messages.filter((message) => message.content.trim().length > 0)
  let start = Math.max(usable.length - HISTORY_LIMIT, 0)
  for (let index = usable.length - 1; index >= 0; index -= 1) {
    const message = usable[index]
    // The briefing is the boundary. A failed compaction leaves an empty
    // assistant message, which the filter above drops, so the old thread is
    // kept rather than silently cut off.
    if (!message || message.role !== 'assistant' || !message.compact) continue
    // Keep the instruction too, so the briefing is a normal user → assistant
    // turn rather than an assistant message that opens the prompt.
    start =
      usable[index - 1]?.compact && usable[index - 1]?.role === 'user'
        ? index - 1
        : index
    break
  }

  // Keep the compact exchange (instruction and briefing) plus the newest turns.
  const keep = usable[start]?.compact ? HISTORY_LIMIT - 2 : HISTORY_LIMIT
  const head = usable[start]?.compact ? usable.slice(start, start + 2) : []
  const tail = usable.slice(start + head.length).slice(-Math.max(keep, 0))
  return [...head, ...tail].map(({ role, content }) => ({ role, content }))
}
