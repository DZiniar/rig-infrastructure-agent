/**
 * Project permissions live in the project folder, not in the API database.
 * The file travels with the checkout, so a teammate and the agent see the same
 * rules, and the panel can edit it without a migration.
 */

/** Path of the permissions file, relative to the project root. */
export const permissionsFileName = '.rig/permissions.json'

/** What the read tools may touch. */
export type ReadPermission = {
  /** Read files inside the project folder. */
  workspace: boolean
  /** Read files outside the project folder, by absolute or escaping path. */
  external: boolean
}

/** What the file tools may change. */
export type WritePermission = {
  /** Create or replace files inside the project folder. Still approval-gated. */
  workspace: boolean
}

/** Which commands the exec tool may start. */
export type ExecPermission = {
  /** Explicit opt-in; commands alone do not enable the tool. */
  enabled: boolean
  /** Binary names resolved through PATH, never paths or shell snippets. */
  commands: string[]
}

/**
 * One remote host the agent may inspect over SSH. The connection is opt-in and
 * disabled by default; reads are always restricted to `workspace`, while
 * remote writes and commands need their own switches.
 */
export type SshPermission = {
  /** Explicit opt-in; a complete target alone does not enable the tool. */
  enabled: boolean
  /** Host name or address, never `user@host` and never an option. */
  host: string
  port: number
  user: string
  /** Absolute folder on the remote host; the remote workspace root. */
  workspace: string
  /** Private key on the agent host; empty uses ssh-agent and default keys. */
  identityFile: string
  /** known_hosts file on the agent host; empty uses ~/.ssh/known_hosts. */
  knownHosts: string
  /** Create or replace files on the remote host. Still approval-gated. */
  write: boolean
  /** Run commands from the project allowlist on the remote host. */
  exec: boolean
}

/** Which local infrastructure the read-only inventory tools may inspect. */
export type InfraPermission = {
  /** Host facts: overview, CPU, memory, disks, network, ports, processes, services. */
  enabled: boolean
  /** Docker daemon state. Separate because the socket reveals host-wide data. */
  docker: boolean
}

/** Whether a tool of one risk level runs directly or asks the user first. */
export type ApprovalMode = 'auto' | 'ask'

/** Which risks need a decision. `destructive` is always `ask` in v1. */
export type ApprovalPolicy = {
  read: ApprovalMode
  write: ApprovalMode
  destructive: 'ask'
}

export type ProjectPermissions = {
  version: 1
  read: ReadPermission
  write: WritePermission
  exec: ExecPermission
  ssh: SshPermission
  infra: InfraPermission
  approvals: ApprovalPolicy
}

/** State of the permissions file on disk, as shown in the panel. */
export type ProjectPermissionsState = {
  directory: string | null
  /** Absolute path of the file; `null` when no project folder is attached. */
  path: string | null
  exists: boolean
  config: ProjectPermissions
  /** Set when the file exists but cannot be read or parsed. */
  error: string | null
}

/** Names that must never be allowlisted, even if a file asks for them. */
const forbiddenCommands = new Set([
  'ash',
  'bash',
  'cmd',
  'csh',
  'dash',
  'doas',
  'env',
  'eval',
  'exec',
  'fish',
  'ksh',
  'powershell',
  'pwsh',
  'sh',
  'su',
  'sudo',
  'tcsh',
  'xargs',
  'zsh',
])

const commandName = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/
const sshHost = /^[A-Za-z0-9](?:[A-Za-z0-9.:-]{0,253}[A-Za-z0-9])?$/
const sshUser = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,31}$/

/** Conservative default: project reads yes, the rest of the disk no. */
export function defaultProjectPermissions(): ProjectPermissions {
  return {
    version: 1,
    read: { workspace: true, external: false },
    write: { workspace: false },
    exec: { enabled: false, commands: [] },
    ssh: {
      enabled: false,
      host: '',
      port: 22,
      user: '',
      workspace: '',
      identityFile: '',
      knownHosts: '',
      write: false,
      exec: false,
    },
    infra: { enabled: false, docker: false },
    approvals: { read: 'auto', write: 'ask', destructive: 'ask' },
  }
}

function sshText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || text.length > max) return ''
  if (text.includes('\x00') || text.includes('\n') || text.includes('\r')) {
    return ''
  }
  return text
}

function sshPath(value: unknown): string {
  const text = sshText(value, 512)
  if (!text) return ''
  if (!text.startsWith('/') && !text.startsWith('~/')) return ''
  return text
}

/** Whether a target has everything the SSH tools need to connect. */
export function isSshConfigured(ssh: SshPermission): boolean {
  return Boolean(
    ssh.enabled &&
      sshHost.test(ssh.host) &&
      sshUser.test(ssh.user) &&
      ssh.workspace.startsWith('/'),
  )
}

/**
 * Normalise one command allowlist entry. Paths, whitespace, shell syntax and
 * interpreter/sudo names are dropped: the agent only ever resolves a bare name
 * through PATH.
 */
export function normalizeCommand(value: string): string | null {
  const name = value.trim()
  if (!name || name.length > 64) return null
  if (!commandName.test(name)) return null
  if (forbiddenCommands.has(name.toLowerCase())) return null
  return name
}

function parseCommands(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const commands: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = normalizeCommand(item)
    if (!name || seen.has(name)) continue
    seen.add(name)
    commands.push(name)
    if (commands.length >= 24) break
  }
  return commands
}

/**
 * Validate the permissions file. Anything unexpected falls back to the
 * conservative defaults, and a file that cannot be understood is rejected:
 * a redacted or broken file must never grant external reads or exec.
 */
export function parseProjectPermissions(text: string): ProjectPermissions {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('The permissions file is not valid JSON.')
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('The permissions file must contain a JSON object.')
  }

  const record = raw as Record<string, unknown>
  if (record.version !== undefined && record.version !== 1) {
    throw new Error('Unsupported permissions file version.')
  }

  const read = record.read
  if (!read || typeof read !== 'object' || Array.isArray(read)) {
    throw new Error('The permissions file has no "read" block.')
  }

  const readRecord = read as Record<string, unknown>
  const write =
    record.write && typeof record.write === 'object' && !Array.isArray(record.write)
      ? (record.write as Record<string, unknown>)
      : {}
  const exec =
    record.exec && typeof record.exec === 'object' && !Array.isArray(record.exec)
      ? (record.exec as Record<string, unknown>)
      : {}
  const approvals =
    record.approvals &&
    typeof record.approvals === 'object' &&
    !Array.isArray(record.approvals)
      ? (record.approvals as Record<string, unknown>)
      : {}
  const ssh =
    record.ssh && typeof record.ssh === 'object' && !Array.isArray(record.ssh)
      ? (record.ssh as Record<string, unknown>)
      : {}
  const infra =
    record.infra && typeof record.infra === 'object' && !Array.isArray(record.infra)
      ? (record.infra as Record<string, unknown>)
      : {}

  const mode = (value: unknown, fallback: ApprovalMode): ApprovalMode =>
    value === 'auto' || value === 'ask' ? value : fallback

  const host = sshText(ssh.host, 253)
  const user = sshText(ssh.user, 32)
  const workspace = sshText(ssh.workspace, 512)
  const port =
    typeof ssh.port === 'number' && Number.isInteger(ssh.port) &&
    ssh.port >= 1 && ssh.port <= 65535
      ? ssh.port
      : 22

  return {
    version: 1,
    read: {
      workspace:
        typeof readRecord.workspace === 'boolean'
          ? readRecord.workspace
          : true,
      external:
        typeof readRecord.external === 'boolean'
          ? readRecord.external
          : false,
    },
    write: {
      workspace: write.workspace === true,
    },
    exec: {
      enabled: exec.enabled === true,
      commands: parseCommands(exec.commands),
    },
    ssh: {
      enabled: ssh.enabled === true,
      host: sshHost.test(host) ? host : '',
      port,
      user: sshUser.test(user) ? user : '',
      workspace: workspace.startsWith('/') ? workspace : '',
      identityFile: sshPath(ssh.identityFile),
      knownHosts: sshPath(ssh.knownHosts),
      write: ssh.write === true,
      exec: ssh.exec === true,
    },
    infra: {
      enabled: infra.enabled === true,
      docker: infra.enabled === true && infra.docker === true,
    },
    approvals: {
      read: mode(approvals.read, 'auto'),
      write: mode(approvals.write, 'ask'),
      // Never auto-approve a destructive tool, even if the file says so.
      destructive: 'ask',
    },
  }
}
