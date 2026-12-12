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
 */
export function contextTokens(
  messages: Array<{ role: 'user' | 'assistant'; usage?: TokenUsage }>,
): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role === 'assistant' && message.usage) {
      return message.usage.inputTokens + message.usage.outputTokens
    }
  }
  return 0
}
