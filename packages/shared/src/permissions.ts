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

/** Conservative default: project reads yes, the rest of the disk no. */
export function defaultProjectPermissions(): ProjectPermissions {
  return {
    version: 1,
    read: { workspace: true, external: false },
    write: { workspace: false },
    exec: { enabled: false, commands: [] },
    approvals: { read: 'auto', write: 'ask', destructive: 'ask' },
  }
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

  const mode = (value: unknown, fallback: ApprovalMode): ApprovalMode =>
    value === 'auto' || value === 'ask' ? value : fallback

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
    approvals: {
      read: mode(approvals.read, 'auto'),
      write: mode(approvals.write, 'ask'),
      // Never auto-approve a destructive tool, even if the file says so.
      destructive: 'ask',
    },
  }
}
