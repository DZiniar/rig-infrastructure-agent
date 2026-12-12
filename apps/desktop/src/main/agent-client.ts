import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  parseChatEventChunk,
  type ApprovalDecision,
  type ApprovalScope,
  type ChatEvent,
  type ChatRequest,
  type Project,
  type ProjectPermissions,
} from '@rig/shared'
import { apiAuthorization, apiBaseUrl } from './api-client'

/**
 * Client for the agent runtime.
 *
 * The desktop never talks to the agent service directly: requests go to the
 * API's `/api/agent` proxy, authenticated with the session's access token. The
 * shared agent token and the internal agent URL stay on the server. The proxy
 * streams the same NDJSON `ChatEvent` lines the mock produces, and the desktop
 * falls back to the mock when the proxy reports the agent is down.
 */

type AgentConfig = {
  baseUrl: string
  timeoutMs: number
}

export type AgentStatus = {
  live: boolean
  url: string
  model?: string
  /** Models the agent allows for this deployment, from its health payload. */
  models?: string[]
  /** Model context limit in tokens, from the agent health payload. */
  contextWindow?: number
}

/**
 * The desktop is started from `apps/desktop`, while `.env` lives at the
 * repository root. Walk up until a `.env` is found; real environment variables
 * always win, so packaged builds keep using the shell.
 */
function loadEnv(): void {
  let directory = process.cwd()
  for (let depth = 0; depth < 6; depth += 1) {
    const file = join(directory, '.env')
    let content = ''
    try {
      content = readFileSync(file, 'utf8')
    } catch {
      content = ''
    }

    if (content) {
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line || line.startsWith('#')) continue
        const separator = line.indexOf('=')
        if (separator === -1) continue
        const key = line.slice(0, separator).trim()
        let value = line.slice(separator + 1).trim()
        if (!key || process.env[key] !== undefined) continue
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1)
        }
        process.env[key] = value
      }
      return
    }

    const parent = dirname(directory)
    if (parent === directory) return
    directory = parent
  }
}

loadEnv()

function config(): AgentConfig {
  return {
    baseUrl: apiBaseUrl(),
    // A run may wait for a person's approval; reset this timer on every event
    // so only a truly silent stream is treated as dead.
    timeoutMs: Number(process.env.AGENT_REQUEST_TIMEOUT || 600) * 1000,
  }
}

async function authorization(): Promise<Record<string, string>> {
  try {
    return { authorization: await apiAuthorization() }
  } catch {
    // Not signed in: the proxy would answer 401 anyway.
    return {}
  }
}

function errorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { detail?: unknown; error?: unknown }
    if (typeof parsed.detail === 'string') return parsed.detail
    if (typeof parsed.error === 'string') return parsed.error
  } catch {
    // Not JSON: fall through to the raw body.
  }
  return body.trim().slice(0, 200) || 'The agent service rejected the request.'
}

/** One short probe used by `app:info` and the runtime badge in the sidebar. */
export async function probeAgent(): Promise<AgentStatus> {
  const agent = config()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 1500)
  try {
    const response = await fetch(`${agent.baseUrl}/api/agent/health`, {
      headers: await authorization(),
      signal: controller.signal,
    })
    if (!response.ok) return { live: false, url: agent.baseUrl }
    const body = (await response.json()) as {
      ok?: boolean
      configured?: boolean
      model?: string
      models?: unknown
      contextWindow?: number
    }
    return {
      live: Boolean(body.ok) && Boolean(body.configured),
      url: agent.baseUrl,
      model: typeof body.model === 'string' ? body.model : undefined,
      models: Array.isArray(body.models)
        ? body.models.filter((entry): entry is string => typeof entry === 'string')
        : undefined,
      contextWindow:
        typeof body.contextWindow === 'number' && body.contextWindow > 0
          ? body.contextWindow
          : undefined,
    }
  } catch {
    return { live: false, url: agent.baseUrl }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `POST /api/agent/run` with an NDJSON response. Every complete line is yielded
 * as it arrives; the caller forwards the events over IPC unchanged.
 */
export async function* streamAgentRun(
  request: ChatRequest,
  project: Project,
  permissions: ProjectPermissions,
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  const agent = config()
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  let timer = setTimeout(() => controller.abort(), agent.timeoutMs)
  const resetTimer = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), agent.timeoutMs)
  }

  try {
    const response = await fetch(`${agent.baseUrl}/api/agent/run`, {
      method: 'POST',
      headers: {
        ...(await authorization()),
        accept: 'application/x-ndjson',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        runId: request.runId,
        projectId: request.projectId,
        message: request.message,
        model: request.model,
        history: request.history,
        compact: request.compact ?? false,
        diagrams: (request.diagrams ?? []).map((entry) => entry.diagram),
        charts: (request.charts ?? []).map((entry) => entry.chart),
        stats: (request.stats ?? []).map((entry) => entry.stats),
        observability: (request.observability ?? []).map(
          (entry) => entry.observability,
        ),
        project: {
          id: project.id,
          name: project.name,
          description: project.description,
          environment: project.environment,
          provider: project.provider,
          region: project.region,
          directory: project.directory,
          accessNotes: project.accessNotes,
          permissions,
        },
      }),
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error(errorDetail(await response.text()))
    }
    if (!response.body) {
      throw new Error('The agent service returned an empty stream.')
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      resetTimer()
      buffer += decoder.decode(value, { stream: true })
      const parsed = parseChatEventChunk(buffer)
      buffer = parsed.rest
      for (const event of parsed.events) {
        resetTimer()
        yield event
      }
    }

    buffer += decoder.decode()
    const tail = parseChatEventChunk(`${buffer}\n`)
    for (const event of tail.events) yield event
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}

/**
 * Verify one saved SSH target on the agent host. The desktop forwards the
 * block through the API; the key and known_hosts never leave the agent.
 */
export async function checkSshTarget(
  ssh: ProjectPermissions['ssh'],
): Promise<void> {
  const agent = config()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 25_000)
  try {
    const response = await fetch(`${agent.baseUrl}/api/agent/ssh/check`, {
      method: 'POST',
      headers: {
        ...(await authorization()),
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ssh }),
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(errorDetail(await response.text()))
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Send one approval decision. Only the IDs and the decision travel back; the
 * frozen tool arguments stay on the agent.
 */
export async function respondToApproval(
  runId: string,
  approvalId: string,
  decision: ApprovalDecision,
  scope: ApprovalScope,
): Promise<void> {
  const agent = config()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const response = await fetch(
      `${agent.baseUrl}/api/agent/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}`,
      {
        method: 'POST',
        headers: {
          ...(await authorization()),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ decision, scope }),
        signal: controller.signal,
      },
    )
    if (!response.ok) {
      throw new Error(errorDetail(await response.text()))
    }
  } finally {
    clearTimeout(timer)
  }
}
