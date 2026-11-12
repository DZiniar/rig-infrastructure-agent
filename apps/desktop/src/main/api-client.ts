import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import type {
  AgentRun,
  ChatEvent,
  CreateProjectInput,
  Project,
  RunStatus,
  ThreadDetail,
  TokenUsage,
  ToolCall,
} from '@rig/shared'

/**
 * Client for the Rig API (`apps/api`).
 *
 * The desktop has no login screen yet, so it signs in anonymously through the
 * Better Auth anonymous plugin. The session cookie is kept in userData, which
 * means projects, threads and runs survive restarts without asking for a
 * password. Linking that anonymous account to a real one is a later step.
 */

type SessionCookie = { name: string; value: string }

const baseUrl = () => {
  const url = process.env.RIG_API_URL || 'http://127.0.0.1:8787'
  return url.replace(/\/$/, '')
}

let cookies: Map<string, string> | null = null
let signingIn: Promise<void> | null = null

function cookieFile(): string {
  return join(app.getPath('userData'), 'api-session.json')
}

function loadCookies(): Map<string, string> {
  if (cookies) return cookies
  cookies = new Map()
  try {
    const stored = JSON.parse(readFileSync(cookieFile(), 'utf8')) as {
      cookies?: SessionCookie[]
    }
    for (const cookie of stored.cookies ?? []) {
      cookies.set(cookie.name, cookie.value)
    }
  } catch {
    // No session yet, or the file was written by an older version.
  }
  return cookies
}

function saveCookies(): void {
  if (!cookies) return
  try {
    const file = cookieFile()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(
      file,
      JSON.stringify({
        cookies: [...cookies].map(([name, value]) => ({ name, value })),
      }),
      { mode: 0o600 },
    )
  } catch (error) {
    console.warn('Could not persist the API session cookie:', error)
  }
}

function cookieHeader(): string {
  return [...loadCookies()]
    .map(([name, value]) => `${name}=${value}`)
    .join('; ')
}

function absorbCookies(response: Response): void {
  const headers = response.headers as Headers & {
    getSetCookie?: () => string[]
  }
  const raw = headers.getSetCookie?.() ?? []
  if (!raw.length) return
  const jar = loadCookies()
  let changed = false
  for (const line of raw) {
    const pair = line.split(';', 1)[0] ?? ''
    const separator = pair.indexOf('=')
    if (separator <= 0) continue
    const name = pair.slice(0, separator).trim()
    const value = pair.slice(separator + 1).trim()
    jar.set(name, value)
    changed = true
  }
  if (changed) saveCookies()
}

async function rawRequest(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'application/json')
  if (init.body) headers.set('content-type', 'application/json')
  const cookie = cookieHeader()
  if (cookie) headers.set('cookie', cookie)

  const response = await fetch(`${baseUrl()}${path}`, {
    ...init,
    headers,
  })
  absorbCookies(response)
  return response
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as {
      error?: string
      message?: string
    }
    return body.error ?? body.message ?? `Request failed (${response.status})`
  } catch {
    return `Request failed (${response.status})`
  }
}

async function signInAnonymously(): Promise<void> {
  const response = await rawRequest('/api/auth/sign-in/anonymous', {
    method: 'POST',
    body: JSON.stringify({}),
  })
  if (!response.ok) {
    throw new Error(
      `Could not start an anonymous API session: ${await errorMessage(response)}`,
    )
  }
}

/** Resolves the anonymous session, creating it once per userData directory. */
async function ensureSession(): Promise<void> {
  if (signingIn) return signingIn

  signingIn = (async () => {
    const check = await rawRequest('/api/me')
    if (check.ok) return
    if (check.status !== 401) {
      throw new Error(`API health check failed: ${await errorMessage(check)}`)
    }
    await signInAnonymously()
  })()

  try {
    await signingIn
  } finally {
    signingIn = null
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  await ensureSession()

  let response = await rawRequest(path, init)
  if (response.status === 401) {
    // The cookie file can outlive a deleted SQLite database. Sign in again.
    await signInAnonymously()
    response = await rawRequest(path, init)
  }

  if (!response.ok) throw new Error(await errorMessage(response))
  return (await response.json()) as T
}

export async function listProjects(): Promise<Project[]> {
  const body = await request<{ projects: Project[] }>('/api/projects')
  return body.projects
}

export async function createProject(
  input: CreateProjectInput,
): Promise<Project> {
  const body = await request<{ project: Project }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return body.project
}

export async function getProjectThread(
  projectId: string,
): Promise<ThreadDetail> {
  return request<ThreadDetail>(
    `/api/projects/${encodeURIComponent(projectId)}/thread`,
  )
}

export async function createRun(input: {
  runId: string
  projectId: string
  threadId: string
  message: string
  userMessageId: string
  assistantMessageId: string
  runtime: 'mock' | 'live'
  model?: string
}): Promise<ThreadDetail> {
  return request<ThreadDetail>(
    `/api/threads/${encodeURIComponent(input.threadId)}/runs`,
    {
      method: 'POST',
      body: JSON.stringify({
        id: input.runId,
        projectId: input.projectId,
        message: input.message,
        userMessageId: input.userMessageId,
        assistantMessageId: input.assistantMessageId,
        runtime: input.runtime,
        model: input.model ?? null,
      }),
    },
  )
}

export async function finishRun(input: {
  runId: string
  status: RunStatus
  content: string
  error?: string | null
  usage?: TokenUsage | null
  tools?: ToolCall[]
  events: ChatEvent[]
}): Promise<AgentRun | null> {
  const body = await request<{ run: AgentRun }>(
    `/api/runs/${encodeURIComponent(input.runId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        status: input.status,
        content: input.content,
        error: input.error ?? null,
        usage: input.usage ?? null,
        tools: input.tools ?? [],
        events: input.events,
      }),
    },
  )
  return body.run
}
