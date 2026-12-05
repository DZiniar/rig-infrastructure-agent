import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  defaultProjectPermissions,
  parseProjectPermissions,
  permissionsFileName,
  type Project,
  type ProjectPermissions,
  type ProjectPermissionsState,
} from '@rig/shared'
import { isUsableDirectory } from './project-setup'

/**
 * The permissions file is the contract between the panel and the agent. Main
 * owns it because the renderer has no filesystem access; the API never stores
 * it, so it survives a database reset and can be committed with the project.
 */

function missingFolder(project: Project): ProjectPermissionsState {
  return {
    directory: project.directory,
    path: project.directory
      ? join(project.directory, permissionsFileName)
      : null,
    exists: false,
    config: defaultProjectPermissions(),
    error: project.directory
      ? 'The project folder no longer exists.'
      : 'Attach a project folder to manage permissions.',
  }
}

export async function inspectProjectPermissions(
  project: Project,
): Promise<ProjectPermissionsState> {
  if (!project.directory) return missingFolder(project)
  if (!(await isUsableDirectory(project.directory))) {
    return missingFolder(project)
  }

  const path = join(project.directory, permissionsFileName)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        directory: project.directory,
        path,
        exists: false,
        config: defaultProjectPermissions(),
        error: null,
      }
    }
    return {
      directory: project.directory,
      path,
      exists: false,
      config: defaultProjectPermissions(),
      error:
        error instanceof Error
          ? `Could not read the permissions file: ${error.message}`
          : 'Could not read the permissions file.',
    }
  }

  try {
    return {
      directory: project.directory,
      path,
      exists: true,
      config: parseProjectPermissions(text),
      error: null,
    }
  } catch (error) {
    // Keep the defaults visible in the panel, but never grant external access
    // from a file that could not be understood.
    return {
      directory: project.directory,
      path,
      exists: true,
      config: defaultProjectPermissions(),
      error:
        error instanceof Error
          ? error.message
          : 'The permissions file could not be parsed.',
    }
  }
}

export async function saveProjectPermissions(
  project: Project,
  input: ProjectPermissions,
): Promise<ProjectPermissionsState> {
  if (!project.directory) throw new Error('Choose a project folder first.')
  if (!(await isUsableDirectory(project.directory))) {
    throw new Error('The project folder no longer exists.')
  }

  // Reuse the parser as the validator: the renderer is not trusted, and a bad
  // shape must not end up in a file the agent reads.
  const config = parseProjectPermissions(JSON.stringify(input))
  const path = join(project.directory, permissionsFileName)

  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  return inspectProjectPermissions(project)
}

/**
 * What the agent receives for one run. A missing file means defaults; a broken
 * file also means defaults (never external access) and a warning in the log.
 */
export async function permissionsForRun(
  project: Project,
): Promise<ProjectPermissions> {
  const state = await inspectProjectPermissions(project)
  if (state.error && state.exists) {
    console.warn('Invalid project permissions, using defaults:', state.error)
  }
  return state.config
}
