/**
 * Project permissions live in the project folder, not in the API database.
 * The file travels with the checkout, so a teammate and the agent see the same
 * rules, and the panel can edit it without a migration.
 */

/** Path of the permissions file, relative to the project root. */
export const permissionsFileName = '.rig/permissions.json'

/** What the read tool may touch. */
export type ReadPermission = {
  /** Read files inside the project folder. */
  workspace: boolean
  /** Read files outside the project folder, by absolute or escaping path. */
  external: boolean
}

export type ProjectPermissions = {
  version: 1
  read: ReadPermission
}

/** Conservative default: project files yes, the rest of the disk no. */
export function defaultProjectPermissions(): ProjectPermissions {
  return {
    version: 1,
    read: { workspace: true, external: false },
  }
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

/**
 * Validate the permissions file. Anything unexpected falls back to the
 * conservative defaults, and a file that cannot be understood is rejected:
 * a redacted or broken file must never grant external reads.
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
  }
}
