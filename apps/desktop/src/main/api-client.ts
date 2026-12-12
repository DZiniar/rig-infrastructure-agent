import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, safeStorage } from 'electron'
import type {
  Account,
  AgentRun,
  AuthConfig,
  ChatEvent,
  CreateProjectInput,
  Project,
  ProjectChart,
  ProjectDiagram,
  ProjectObservability,
  ProjectStats,
  RunStatus,
  SignInInput,
  SignUpInput,
  Thread,
  ThreadDetail,
  TokenUsage,
  ToolCall,
  TranscriptBlock,
  UpdateProjectInput,
} from '@rig/shared'

/**
 * Client for the Rig API (`apps/api`).
 *
 * There are no guest accounts: every API call belongs to a real session. The
 * long-lived session cookie is the refresh credential and is encrypted with
 * the OS keychain via Electron safeStorage. Every data call uses a 15-minute
 * JWT access token obtained from the cookie; the cookie itself never goes on
 * the wire after the initial exchange.
 */

type SessionCookie = { name: string; value: string }

const baseUrl = () => {
  // Match BETTER_AUTH_URL in the API: Better Auth rejects sensitive sign-in
  // calls whose Origin is not a trusted origin, and localhost/127.0.0.1 are
  // different origins to the browser security model.
  const url = process.env.RIG_API_URL || 'http://localhost:8787'
  return url.replace(/\/$/, '')
}

/** Renew before the server-side expiry, so a request never races the clock. */
const TOKEN_SKEW_MS = 30_000

let cookies: Map<string, string> | null = null
let accessToken: { token: string; expiresAt: number } | null = null

function cookieFile(): string {
  return join(app.getPath('userData'), 'api-session.json')
}

function loadCookies(): Map<string, string> {
  if (cookies) return cookies
  cookies = new Map()
  let needsMigration = false
  try {
    const stored = JSON.parse(readFileSync(cookieFile(), 'utf8')) as {
      encrypted?: boolean
      data?: string
      cookies?: SessionCookie[]
    }
    const list = stored.encrypted
      ? (JSON.parse(
          safeStorage.decryptString(Buffer.from(stored.data ?? '', 'base64')),
        ) as { cookies?: SessionCookie[] }).cookies
      : stored.cookies
    needsMigration = !stored.encrypted
    for (const cookie of list ?? []) {
      cookies.set(cookie.name, cookie.value)
    }
  } catch {
    // No session yet, an unreadable keychain entry, or a file from an older
    // version. The login screen replaces it with a real session.
  }
  // Rewrite a plaintext file from the pre-safeStorage version in place.
  if (needsMigration && cookies.size > 0) saveCookies()
  return cookies
}

function saveCookies(): void {
  if (!cookies) return
  try {
    const file = cookieFile()
    const list = [...cookies].map(([name, value]) => ({ name, value }))
    mkdirSync(dirname(file), { recursive: true })

    if (safeStorage.isEncryptionAvailable()) {
      if (
        process.platform === 'linux' &&
        safeStorage.getSelectedStorageBackend() === 'basic_text'
      ) {
        console.warn(
          'The OS keychain backend is basic_text; install gnome-keyring or KWallet for real encryption at rest.',
        )
      }
      const data = safeStorage
        .encryptString(JSON.stringify({ cookies: list }))
        .toString('base64')
      writeFileSync(
        file,
        JSON.stringify({ version: 2, encrypted: true, data }),
        { mode: 0o600 },
      )
    } else {
      console.warn(
        'The OS keychain is unavailable; the API session cookie is stored unencrypted with 0600 permissions.',
      )
      writeFileSync(
        file,
        JSON.stringify({ version: 1, cookies: list }),
        { mode: 0o600 },
      )
    }
    // `mode` only applies when the file is created; tighten an existing one.
    chmodSync(file, 0o600)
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
    // A cleared cookie (`name=; Max-Age=0`) means "forget it", not "send an
    // empty value" on the next request.
    if (value) jar.set(name, value)
    else jar.delete(name)
    changed = true
  }
  if (changed) saveCookies()
}

async function rawRequest(
  path: string,
  init: RequestInit = {},
  token?: string,
): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'application/json')
  // Better Auth's sensitive endpoints (email sign-in, sign-up) require an
  // Origin header. The desktop main process has no browser origin, so send the
  // API origin explicitly; it is already in the API's trusted origins.
  headers.set('origin', new URL(baseUrl()).origin)
  if (init.body) headers.set('content-type', 'application/json')
  if (token) {
    // Data routes see only the short-lived access token. The refresh cookie is
    // reserved for `/api/me` and the token exchange.
    headers.set('authorization', `Bearer ${token}`)
  } else {
    const cookie = cookieHeader()
    if (cookie) headers.set('cookie', cookie)
  }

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

/** Reads `exp` from the JWT so a cached token is never reused past its life. */
function jwtExpiresAt(token: string): number {
  try {
    const payload = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { exp?: unknown }
    return typeof payload.exp === 'number' ? payload.exp * 1000 : 0
  } catch {
    return 0
  }
}

/** Exchanges the refresh cookie for a fresh short-lived access token. */
async function fetchAccessToken(): Promise<string> {
  const response = await rawRequest('/api/auth/token')
  if (!response.ok) {
    throw new Error(
      `Could not refresh the access token: ${await errorMessage(response)}`,
    )
  }
  const body = (await response.json()) as { token?: string }
  if (!body.token) throw new Error('The API returned no access token.')

  accessToken = { token: body.token, expiresAt: jwtExpiresAt(body.token) }
  return body.token
}

async function ensureAccessToken(force = false): Promise<string> {
  if (
    !force &&
    accessToken &&
    accessToken.expiresAt - Date.now() > TOKEN_SKEW_MS
  ) {
    return accessToken.token
  }

  accessToken = null
  return fetchAccessToken()
}


/** Base URL of the Rig API, exposed for the agent proxy client. */
export function apiBaseUrl(): string {
  return baseUrl()
}

/** Bearer header value for data routes, refreshing the token when needed. */
export async function apiAuthorization(): Promise<string> {
  return `Bearer ${await ensureAccessToken()}`
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response = await rawRequest(path, init, await ensureAccessToken())
  if (response.status === 401) {
    // Expired or revoked token: exchange the refresh cookie once more.
    response = await rawRequest(path, init, await ensureAccessToken(true))
  }

  if (!response.ok) throw new Error(await errorMessage(response))
  return (await response.json()) as T
}

type ConfigResponse = {
  demo: AuthConfig['demo']
  socialProviders: string[]
}

/** Public sign-in options, available without a session. */
export async function getAuthConfig(): Promise<AuthConfig> {
  const response = await rawRequest('/api/config')
  if (!response.ok) {
    throw new Error(await errorMessage(response))
  }
  const body = (await response.json()) as ConfigResponse
  return {
    demo: body.demo,
    socialProviders: body.socialProviders ?? [],
  }
}

/** Returns `null` when the stored cookie has no valid session. */
export async function getAccount(): Promise<Account | null> {
  const response = await rawRequest('/api/me')
  if (response.status === 401) return null
  if (!response.ok) {
    throw new Error(await errorMessage(response))
  }
  return (await response.json()) as Account
}

/**
 * Sign-in and sign-up go through the cookie jar, not a bearer token: Better
 * Auth replaces the session cookie in the response.
 */
async function authenticate(
  path: '/api/auth/sign-in/email' | '/api/auth/sign-up/email',
  body: SignInInput | SignUpInput,
): Promise<Account> {
  accessToken = null
  const response = await rawRequest(path, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(await errorMessage(response))

  accessToken = null
  const account = await getAccount()
  if (!account) {
    throw new Error('The API did not return a session after sign-in.')
  }
  return account
}

export function signIn(input: SignInInput): Promise<Account> {
  return authenticate('/api/auth/sign-in/email', input)
}

export function signUp(input: SignUpInput): Promise<Account> {
  return authenticate('/api/auth/sign-up/email', input)
}

/**
 * Ends the current session locally even when the API call fails. The app then
 * returns to the sign-in screen; no replacement session is created.
 */
export async function signOut(): Promise<void> {
  try {
    await rawRequest('/api/auth/sign-out', {
      method: 'POST',
      body: JSON.stringify({}),
    })
  } catch (error) {
    console.warn('The API sign-out request failed; clearing locally:', error)
  } finally {
    cookies?.clear()
    saveCookies()
    accessToken = null
  }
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

export async function updateProject(
  projectId: string,
  input: UpdateProjectInput,
): Promise<Project> {
  const body = await request<{ project: Project }>(
    `/api/projects/${encodeURIComponent(projectId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
    },
  )
  return body.project
}

export async function getProjectThread(
  projectId: string,
): Promise<ThreadDetail> {
  return request<ThreadDetail>(
    `/api/projects/${encodeURIComponent(projectId)}/thread`,
  )
}

/** Conversations inside a project, newest activity first. */
export async function listThreads(projectId: string): Promise<Thread[]> {
  const body = await request<{ threads: Thread[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/threads`,
  )
  return body.threads
}

export async function createThread(projectId: string): Promise<Thread> {
  const body = await request<{ thread: Thread }>(
    `/api/projects/${encodeURIComponent(projectId)}/threads`,
    { method: 'POST', body: JSON.stringify({}) },
  )
  return body.thread
}

export async function getThread(threadId: string): Promise<ThreadDetail> {
  return request<ThreadDetail>(
    `/api/threads/${encodeURIComponent(threadId)}`,
  )
}

export async function deleteProject(projectId: string): Promise<void> {
  await request<{ ok: boolean }>(
    `/api/projects/${encodeURIComponent(projectId)}`,
    { method: 'DELETE' },
  )
}

/** Charts the agent drew in one project, newest first. */
export async function listProjectCharts(
  projectId: string,
): Promise<ProjectChart[]> {
  const body = await request<{ charts: ProjectChart[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/charts`,
  )
  return body.charts
}

/** Metric tiles the agent saved in one project, newest first. */
export async function listProjectStats(
  projectId: string,
): Promise<ProjectStats[]> {
  const body = await request<{ stats: ProjectStats[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/stats`,
  )
  return body.stats
}

/** Diagrams the agent saved in one project, newest first. */
export async function listProjectDiagrams(
  projectId: string,
): Promise<ProjectDiagram[]> {
  const body = await request<{ diagrams: ProjectDiagram[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/diagrams`,
  )
  return body.diagrams
}

/** Observability dashboards the agent saved in one project, newest first. */
export async function listProjectObservability(
  projectId: string,
): Promise<ProjectObservability[]> {
  const body = await request<{ observability: ProjectObservability[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/observability`,
  )
  return body.observability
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
  compact?: boolean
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
        compact: input.compact ?? false,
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
  blocks?: TranscriptBlock[]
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
        blocks: input.blocks ?? [],
        events: input.events,
      }),
    },
  )
  return body.run
}
