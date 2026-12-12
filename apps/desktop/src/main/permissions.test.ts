import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  defaultProjectPermissions,
  permissionsFileName,
  type Project,
} from '@rig/shared'
import {
  inspectProjectPermissions,
  permissionsForRun,
  saveProjectPermissions,
} from './permissions'

function project(directory: string | null): Project {
  return {
    id: 'prj_test',
    name: 'checkout-lab',
    description: 'Mock checkout stack',
    environment: 'staging',
    health: 'healthy',
    provider: 'Hetzner',
    region: 'fsn1',
    directory,
    accessNotes: '',
    onboardingCompletedAt: null,
    createdAt: 1,
    lastActiveAt: 1,
  }
}

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rig-permissions-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

describe('inspectProjectPermissions', () => {
  it('asks for a folder when the project has none', async () => {
    const state = await inspectProjectPermissions(project(null))

    expect(state).toMatchObject({
      directory: null,
      path: null,
      exists: false,
      error: 'Attach a project folder to manage permissions.',
    })
    expect(state.config).toEqual(defaultProjectPermissions())
  })

  it('returns safe defaults when the file does not exist yet', async () => {
    const state = await inspectProjectPermissions(project(directory))

    expect(state).toMatchObject({
      directory,
      path: join(directory, permissionsFileName),
      exists: false,
      error: null,
    })
    expect(state.config.read).toEqual({ workspace: true, external: false })
  })

  it('reports a folder that disappeared', async () => {
    const state = await inspectProjectPermissions(
      project(join(directory, 'gone')),
    )

    expect(state.error).toBe('The project folder no longer exists.')
    expect(state.config.read.external).toBe(false)
  })
})

describe('saveProjectPermissions', () => {
  it('creates the file and reads it back', async () => {
    const saved = await saveProjectPermissions(project(directory), {
      version: 1,
      read: { workspace: true, external: true },
      write: { workspace: true },
      exec: { enabled: true, commands: ['git', 'docker'] },
      ssh: {
        enabled: true,
        host: 'deploy.example.com',
        port: 22,
        user: 'rig',
        workspace: '/srv/app',
        identityFile: '',
        knownHosts: '',
        write: false,
        exec: true,
      },
      infra: { enabled: false, docker: false },
      observability: {
        enabled: false,
        loki: { url: '', orgId: '' },
        prometheus: { url: '' },
      },
      approvals: { read: 'auto', write: 'ask', destructive: 'ask' },
    })

    expect(saved).toMatchObject({ exists: true, error: null })
    expect(saved.config.read).toEqual({ workspace: true, external: true })
    expect(saved.config.write).toEqual({ workspace: true })
    expect(saved.config.exec).toEqual({
      enabled: true,
      commands: ['git', 'docker'],
    })
    expect(saved.config.ssh.host).toBe('deploy.example.com')
    expect(saved.config.ssh.exec).toBe(true)

    const raw = await readFile(join(directory, permissionsFileName), 'utf8')
    expect(JSON.parse(raw)).toEqual({
      version: 1,
      read: { workspace: true, external: true },
      write: { workspace: true },
      exec: { enabled: true, commands: ['git', 'docker'] },
      ssh: {
        enabled: true,
        host: 'deploy.example.com',
        port: 22,
        user: 'rig',
        workspace: '/srv/app',
        identityFile: '',
        knownHosts: '',
        write: false,
        exec: true,
      },
      infra: { enabled: false, docker: false },
      observability: {
        enabled: false,
        loki: { url: '', orgId: '' },
        prometheus: { url: '' },
      },
      approvals: { read: 'auto', write: 'ask', destructive: 'ask' },
    })
    expect(raw.endsWith('\n')).toBe(true)
  })

  it('validates the payload before writing it', async () => {
    await expect(
      saveProjectPermissions(project(directory), {
        version: 1,
        read: 'everything',
      } as never),
    ).rejects.toThrow(/read/)

    await expect(
      saveProjectPermissions(project(directory), {
        version: 2,
        read: { workspace: true, external: true },
      } as never),
    ).rejects.toThrow(/version/)
  })

  it('refuses to write without a usable folder', async () => {
    await expect(
      saveProjectPermissions(project(null), defaultProjectPermissions()),
    ).rejects.toThrow(/Choose a project folder/)

    await expect(
      saveProjectPermissions(
        project(join(directory, 'gone')),
        defaultProjectPermissions(),
      ),
    ).rejects.toThrow(/no longer exists/)
  })
})

describe('broken permission files', () => {
  it('falls back to workspace-only reads and keeps the error visible', async () => {
    await mkdir(join(directory, '.rig'), { recursive: true })
    await writeFile(join(directory, permissionsFileName), '{"read":')

    const state = await inspectProjectPermissions(project(directory))
    expect(state.exists).toBe(true)
    expect(state.error).toMatch(/not valid JSON/)
    expect(state.config).toEqual(defaultProjectPermissions())
  })

  it('never lets a broken file grant external access to the agent', async () => {
    await mkdir(join(directory, '.rig'), { recursive: true })
    await writeFile(
      join(directory, permissionsFileName),
      '{"version": 1, "read": {"workspace": true, "external": "yes"}}',
    )

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const permissions = await permissionsForRun(project(directory))

    expect(permissions.read).toEqual({ workspace: true, external: false })
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns when the file exists but cannot be parsed', async () => {
    await mkdir(join(directory, '.rig'), { recursive: true })
    await writeFile(join(directory, permissionsFileName), 'not json')

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const permissions = await permissionsForRun(project(directory))

    expect(permissions).toEqual(defaultProjectPermissions())
    expect(warn).toHaveBeenCalledWith(
      'Invalid project permissions, using defaults:',
      'The permissions file is not valid JSON.',
    )
  })
})
