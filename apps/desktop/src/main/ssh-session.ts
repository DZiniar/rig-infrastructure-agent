import {
  emptySshSession,
  isSshConfigured,
  type Project,
  type SshPermission,
  type SshSession,
} from '@rig/shared'
import { checkSshTarget } from './agent-client'
import { inspectProjectPermissions } from './permissions'

/**
 * SSH sessions live in the desktop main process, not in the renderer.
 *
 * The tools themselves dial the host per call, so a session here means "this
 * project's saved target was verified and is ready". Opening and re-opening it
 * asks the agent service to run `rig-ssh check` on the host that owns the key,
 * which validates the host key, the identity, the remote workspace and SFTP in
 * one pass. The saved target stays in `.rig/permissions.json`; the session
 * state is memory only, so a restarted app reconnects from the file and the UI
 * never keeps a stale "connected" plaque.
 */

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message
  return 'Could not reach the SSH host.'
}

type Emit = (session: SshSession) => void

export class SshSessions {
  private readonly states = new Map<string, SshSession>()
  private readonly pending = new Map<string, Promise<SshSession>>()
  private readonly emit: Emit

  constructor(emit: Emit) {
    this.emit = emit
  }

  get(projectId: string): SshSession {
    return this.states.get(projectId) ?? emptySshSession(projectId)
  }

  /**
   * Open the saved target when it is configured and not already connected.
   * Called when the user opens a project and before a run, so a dropped session
   * comes back without another trip through setup.
   */
  async ensure(project: Project): Promise<SshSession> {
    const state = await inspectProjectPermissions(project)
    const ssh = state.config.ssh
    if (!isSshConfigured(ssh)) {
      const current = this.get(project.id)
      return current.status === 'disconnected'
        ? current
        : this.disconnect(project.id)
    }

    const current = this.get(project.id)
    if (
      current.status === 'connected' &&
      current.host === ssh.host &&
      current.user === ssh.user &&
      current.port === ssh.port &&
      current.workspace === ssh.workspace
    ) {
      return current
    }
    return this.open(project.id, ssh)
  }

  /** Re-open the saved target; missing or incomplete configuration is an error state. */
  async connect(project: Project): Promise<SshSession> {
    const state = await inspectProjectPermissions(project)
    const ssh = state.config.ssh
    if (!isSshConfigured(ssh)) {
      return this.set({
        ...this.get(project.id),
        status: 'error',
        connectedAt: null,
        error:
          'No complete SSH target is saved. Add the host, user and remote workspace in Permissions.',
      })
    }
    return this.open(project.id, ssh)
  }

  disconnect(projectId: string): SshSession {
    const current = this.get(projectId)
    return this.set({
      ...current,
      status: 'disconnected',
      connectedAt: null,
      error: null,
    })
  }

  /** Drop every session, e.g. on sign-out or when a folder changes. */
  reset(): void {
    this.states.clear()
    this.pending.clear()
  }

  private open(projectId: string, ssh: SshPermission): Promise<SshSession> {
    const existing = this.pending.get(projectId)
    if (existing) return existing

    const target = {
      projectId,
      host: ssh.host,
      user: ssh.user,
      port: ssh.port,
      workspace: ssh.workspace,
    }

    this.set({
      ...target,
      status: 'connecting',
      connectedAt: null,
      error: null,
    })

    const task = (async (): Promise<SshSession> => {
      try {
        await checkSshTarget(ssh)
        return this.set({
          ...target,
          status: 'connected',
          connectedAt: Date.now(),
          error: null,
        })
      } catch (error) {
        return this.set({
          ...target,
          status: 'error',
          connectedAt: null,
          error: errorDetail(error),
        })
      } finally {
        this.pending.delete(projectId)
      }
    })()

    this.pending.set(projectId, task)
    return task
  }

  private set(session: SshSession): SshSession {
    this.states.set(session.projectId, session)
    this.emit(session)
    return session
  }
}
