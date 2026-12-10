/**
 * SSH session contracts and the parser that turns a project's access notes
 * into a connection hint. The desktop verifies the target with `rig-ssh check`
 * and remembers the session in main; the renderer only sees this state.
 */

/** State of the one SSH target a project may use. */
export type SshSessionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error'

export type SshSession = {
  projectId: string
  status: SshSessionStatus
  host: string
  user: string
  port: number
  /** Remote workspace root; every remote path stays below it. */
  workspace: string
  /** Last successful verification, Unix milliseconds. */
  connectedAt: number | null
  /** Short, user-facing reason for the last failed attempt. */
  error: string | null
}

/** A connection target detected in the access notes. */
export type SshTargetHint = {
  host: string
  user: string
  port: number
  workspace: string
}

const sshHost = /^[A-Za-z0-9](?:[A-Za-z0-9.:-]{0,253}[A-Za-z0-9])?$/
const sshUser = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$/

/** The empty state before anything is configured or tried. */
export function emptySshSession(projectId: string): SshSession {
  return {
    projectId,
    status: 'disconnected',
    host: '',
    user: '',
    port: 22,
    workspace: '',
    connectedAt: null,
    error: null,
  }
}

function parsePort(value: string | undefined): number | null {
  if (!value) return null
  const port = Number(value)
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

function parseTarget(token: string): {
  host: string
  user: string
  workspace: string
} | null {
  const match = /^(?:([^@\s]+)@)?(\[[^\]]+\]|[^:\s]+)(?::(\/[^\s]*))?$/.exec(
    token,
  )
  if (!match) return null

  const user = match[1] ?? ''
  const host = (match[2] ?? '').replace(/^\[|\]$/g, '')
  if (!sshHost.test(host)) return null
  if (user && !sshUser.test(user)) return null
  return { host, user, workspace: match[3] ?? '' }
}

/**
 * Find the first public SSH target written in the notes, e.g.
 * `ssh deploy@203.0.113.10` or `ssh -p 2222 rig@host:/srv/app`.
 * Options that take a value are skipped; every other line is ignored, so an
 * `ssh-keyscan` line or prose never becomes a target.
 */
export function parseSshInstructions(text: string): SshTargetHint | null {
  const lines = text.split(/\r?\n/)
  const fallbackWorkspace =
    /(?:^|\n)\s*(?:remote\s+workspace|workspace|project\s+(?:path|folder)|directory)\s*[:=]\s*(\/[^\s#]+)/i.exec(
      text,
    )?.[1] ??
    /(?:^|\n)\s*(?:\$?\s*cd)\s+(\/[^\s#]+)/i.exec(text)?.[1] ??
    ''

  for (const raw of lines) {
    const line = raw.trim().replace(/^(?:[$>#%]|PS [^>]*>)\s+/, '')
    const tokens = line.split(/\s+/)
    if (tokens[0] !== 'ssh') continue

    let user = ''
    let host = ''
    let port = 22
    let workspace = ''

    let index = 1
    while (index < tokens.length) {
      const token = tokens[index]
      if (!token) break

      if (token === '-p' || token === '-P') {
        port = parsePort(tokens[index + 1]) ?? port
        index += 2
        continue
      }
      if (token.startsWith('-p') && token.length > 2) {
        port = parsePort(token.slice(2)) ?? port
        index += 1
        continue
      }
      if (token === '-l') {
        const value = tokens[index + 1] ?? ''
        if (sshUser.test(value)) user = value
        index += 2
        continue
      }
      if (token.startsWith('-')) {
        // Flags such as -i, -o, -F, -J and -c take one value; skip it too.
        index += /^-[iIoFJcme]$/.test(token) ? 2 : 1
        continue
      }

      const target = parseTarget(token.replace(/[.,;]+$/, ''))
      if (!target) break
      host = target.host
      user = user || target.user
      workspace = target.workspace
      break
    }

    if (host) {
      return { host, user, port, workspace: workspace || fallbackWorkspace }
    }
  }

  return null
}
