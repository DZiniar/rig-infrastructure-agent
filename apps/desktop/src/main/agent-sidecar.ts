import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Supervisor for the local Python agent service.
 *
 * The desktop never calls the agent directly; requests go through the API's
 * `/api/agent` proxy. This supervisor only makes sure the service behind that
 * proxy exists: on app start it spawns `uv run ... uvicorn` when the configured
 * `AGENT_SERVICE_URL` is local, waits for `/health`, restarts the child after a
 * crash, and stops it on quit. A non-loopback URL means the service is managed
 * elsewhere, so nothing is spawned.
 */

export type SidecarState =
  | 'external'
  | 'starting'
  | 'live'
  | 'restarting'
  | 'unavailable'
  | 'stopped'

export type SidecarConfig = {
  enabled: boolean
  url: string
  host: string
  port: number
}

export const DEFAULT_AGENT_URL = 'http://127.0.0.1:8788'

const HEALTH_POLL_MS = 500
/** `uv` may need to resolve and install the environment on first start. */
const HEALTH_TIMEOUT_MS = 60_000
const STOP_TIMEOUT_MS = 5_000
const RESTART_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 15_000]

function isLoopbackHost(host: string): boolean {
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]'
  )
}

/**
 * A local URL (or no URL) means the desktop owns the sidecar. Anything else is
 * treated as an externally managed service.
 */
export function resolveSidecarConfig(
  env: NodeJS.ProcessEnv = process.env,
): SidecarConfig {
  const raw = env.AGENT_SERVICE_URL?.trim()
  const url = raw || DEFAULT_AGENT_URL

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { enabled: false, url, host: '127.0.0.1', port: 8788 }
  }

  const host = parsed.hostname
  const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80))
  return {
    enabled: isLoopbackHost(host) && Number.isInteger(port) && port > 0,
    url: url.replace(/\/$/, ''),
    host: host === 'localhost' || host === '::1' ? '127.0.0.1' : host,
    port,
  }
}

/** Exponential with a cap; the array defines both delays and the ceiling. */
export function restartDelay(attempt: number): number {
  const index = Math.min(Math.max(attempt, 0), RESTART_DELAYS_MS.length - 1)
  return RESTART_DELAYS_MS[index] ?? 15_000
}

/**
 * Walk up from `start` until the agent package is found. The desktop runs from
 * `apps/desktop` in development and from the repository root in scripts; both
 * find `apps/agent/pyproject.toml` the same way.
 */
export function findAgentDirectory(start: string = process.cwd()): string | null {
  const override = process.env.RIG_AGENT_DIR
  if (override && existsSync(join(override, 'pyproject.toml'))) {
    return resolve(override)
  }

  let directory = resolve(start)
  for (let depth = 0; depth < 8; depth += 1) {
    const candidate = join(directory, 'apps', 'agent')
    if (existsSync(join(candidate, 'pyproject.toml'))) return candidate
    if (existsSync(join(directory, 'pyproject.toml'))) {
      const packageName = directory.split(/[\\/]/).pop()
      if (packageName === 'agent') return directory
    }

    const parent = resolve(directory, '..')
    if (parent === directory) break
    directory = parent
  }
  return null
}

async function isHealthy(url: string, timeoutMs = 1_000): Promise<boolean> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${url}/health`, { signal: controller.signal })
    if (!response.ok) return false
    const body = (await response.json()) as { ok?: boolean }
    return body.ok === true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

export type AgentSidecarOptions = {
  config?: SidecarConfig
  /** Directory containing `apps/agent`; resolved from the cwd by default. */
  startDirectory?: string
  log?: (...args: unknown[]) => void
}

export class AgentSidecar {
  private readonly config: SidecarConfig
  private readonly startDirectory?: string
  private readonly log: (...args: unknown[]) => void
  private child: ChildProcess | null = null
  private state: SidecarState = 'stopped'
  private restartTimer: NodeJS.Timeout | null = null
  private attempts = 0
  private generation = 0
  private starting = false
  private stopping = false
  private exitHookInstalled = false

  constructor(options: AgentSidecarOptions = {}) {
    this.config = options.config ?? resolveSidecarConfig()
    this.startDirectory = options.startDirectory
    this.log = options.log ?? ((...args) => console.log('[agent-sidecar]', ...args))
    if (!this.config.enabled) this.state = 'external'
  }

  getState(): SidecarState {
    return this.state
  }

  getUrl(): string {
    return this.config.url
  }

  async start(): Promise<void> {
    if (!this.config.enabled || this.stopping) return
    if (this.child || this.starting) return

    this.starting = true
    try {
      // `make dev` or a previous desktop session may already own the port.
      if (await isHealthy(this.config.url)) {
        this.state = 'live'
        this.attempts = 0
        this.log(`already healthy at ${this.config.url}`)
        return
      }

      this.spawnChild()
      void this.waitForHealth(++this.generation)
    } finally {
      this.starting = false
    }
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.generation += 1
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }

    const child = this.child
    this.child = null
    this.state = 'stopped'
    if (!child) return

    await new Promise<void>((resolveStop) => {
      const killTimer = setTimeout(() => this.killTree(child, 'SIGKILL'), STOP_TIMEOUT_MS)
      killTimer.unref?.()
      child.once('exit', () => {
        clearTimeout(killTimer)
        resolveStop()
      })
      this.killTree(child, 'SIGTERM')
    })
  }

  /**
   * `uv run` execs uvicorn in a child process. A plain `child.kill()` would
   * leave the Python server running as an orphan, so put the sidecar in its
   * own process group and signal the whole group.
   */
  private killTree(child: ChildProcess, signal: NodeJS.Signals): void {
    if (process.platform === 'win32') {
      if (signal === 'SIGKILL') {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
        })
      } else {
        child.kill(signal)
      }
      return
    }

    try {
      if (child.pid) process.kill(-child.pid, signal)
      else child.kill(signal)
    } catch {
      try {
        child.kill(signal)
      } catch {
        // Already gone.
      }
    }
  }

  private spawnChild(): void {
    const agentDirectory = findAgentDirectory(this.startDirectory)
    if (!agentDirectory) {
      this.state = 'unavailable'
      this.log(
        'agents directory not found; set RIG_AGENT_DIR or start the service manually',
      )
      return
    }

    const args = [
      'run',
      '--directory',
      agentDirectory,
      'uvicorn',
      'rig_agent.app:app',
      '--host',
      this.config.host,
      '--port',
      String(this.config.port),
    ]
    this.log(`starting uv at ${this.config.host}:${this.config.port}`)
    this.state = 'starting'

    const child = spawn('uv', args, {
      cwd: agentDirectory,
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      // Own process group, so stop() can signal uv and uvicorn together.
      detached: process.platform !== 'win32',
    })
    this.child = child

    // Last-resort cleanup when Electron exits without `before-quit`.
    if (!this.exitHookInstalled) {
      this.exitHookInstalled = true
      process.once('exit', () => {
        if (this.child) this.killTree(this.child, 'SIGTERM')
      })
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      this.log(chunk.toString().trimEnd())
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      this.log(chunk.toString().trimEnd())
    })

    child.once('error', (error) => {
      this.child = null
      this.state = 'unavailable'
      this.log(`could not start uv: ${error.message}`)
    })

    child.once('exit', (code, signal) => {
      this.child = null
      if (this.stopping) {
        this.state = 'stopped'
        return
      }
      this.log(`exited (code ${code ?? '-'}, signal ${signal ?? '-'})`)
      this.scheduleRestart()
    })
  }

  private async waitForHealth(generation: number): Promise<void> {
    const deadline = Date.now() + HEALTH_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (this.stopping || generation !== this.generation) return
      if (await isHealthy(this.config.url)) {
        if (this.stopping || generation !== this.generation) return
        this.state = 'live'
        this.attempts = 0
        this.log(`live at ${this.config.url}`)
        return
      }
      await sleep(HEALTH_POLL_MS)
    }
    if (generation === this.generation && !this.stopping) {
      this.state = 'unavailable'
      this.log('health check timed out')
    }
  }

  private scheduleRestart(): void {
    if (this.stopping || this.restartTimer) return
    const delay = restartDelay(this.attempts)
    this.attempts += 1
    this.state = 'restarting'
    this.log(`restarting in ${delay} ms`)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      void this.start()
    }, delay)
    this.restartTimer.unref?.()
  }
}
