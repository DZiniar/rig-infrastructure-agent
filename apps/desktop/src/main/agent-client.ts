import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  ChatEvent,
  ChatRequest,
  Project,
  ProjectPermissions,
} from '@rig/shared'

/**
 * Client for the agent service (FastAPI + LangGraph, running on the box).
 *
 * The service streams the same `ChatEvent` union as the mock, one JSON object
 * per line. Main uses it when a model key is configured and falls back to the
 * mock when the service is down, so the desktop stays usable without Python.
 */

type AgentConfig = {
  url: string
  token: string | null
  timeoutMs: number
}

export type AgentStatus = {
  live: boolean
  url: string
  model?: string
}

const eventTypes = new Set(['status', 'tool', 'text', 'done', 'error'])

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
    url: (process.env.AGENT_SERVICE_URL || 'http://127.0.0.1:8788').replace(
      /\/$/,
      '',
    ),
    token: process.env.AGENT_SERVICE_TOKEN || null,
    timeoutMs: Number(process.env.AGENT_REQUEST_TIMEOUT || 120) * 1000,
  }
}

function headers(config: AgentConfig): Record<string, string> {
  return config.token ? { 'x-agent-token': config.token } : {}
}

function errorDetail(body: string): string {
  try {
    const parsed = JSON.parse(body) as { detail?: unknown }
    if (typeof parsed.detail === 'string') return parsed.detail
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
    const response = await fetch(`${agent.url}/health`, {
      headers: headers(agent),
      signal: controller.signal,
    })
    if (!response.ok) return { live: false, url: agent.url }
    const body = (await response.json()) as {
      ok?: boolean
      configured?: boolean
      model?: string
    }
    return {
      live: Boolean(body.ok) && Boolean(body.configured),
      url: agent.url,
      model: typeof body.model === 'string' ? body.model : undefined,
    }
  } catch {
    return { live: false, url: agent.url }
  } finally {
    clearTimeout(timer)
  }
}

function parseEvent(line: string): ChatEvent | null {
  try {
    const event = JSON.parse(line) as ChatEvent
    if (!event || typeof event !== 'object') return null
    if (!eventTypes.has(event.type)) return null
    return event
  } catch {
    return null
  }
}

/**
 * `POST /run` with an NDJSON response. Every complete line is yielded as it
 * arrives; the caller forwards the events over IPC unchanged.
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
  const timer = setTimeout(() => controller.abort(), agent.timeoutMs)

  try {
    const response = await fetch(`${agent.url}/run`, {
      method: 'POST',
      headers: {
        ...headers(agent),
        accept: 'application/x-ndjson',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        runId: request.runId,
        projectId: request.projectId,
        message: request.message,
        history: request.history,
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

    const emit = function* (): Generator<ChatEvent> {
      let index = buffer.indexOf('\n')
      while (index !== -1) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line) {
          const event = parseEvent(line)
          if (event) yield event
        }
        index = buffer.indexOf('\n')
      }
    }

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      yield* emit()
    }

    buffer += decoder.decode()
    if (buffer.trim()) {
      const event = parseEvent(buffer.trim())
      if (event) yield event
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  }
}
