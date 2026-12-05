import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Project } from '@rig/shared'
import {
  createProjectFile,
  inspectProject,
  isUsableDirectory,
} from './project-setup'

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
    accessNotes: 'Run `make up`, open http://localhost:18080.',
    onboardingCompletedAt: null,
    createdAt: 1,
    lastActiveAt: 1,
  }
}

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rig-onboarding-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('inspectProject', () => {
  it('reports all context files missing for a folder without them', async () => {
    const status = await inspectProject(project(directory))

    expect(status.directoryExists).toBe(true)
    expect(status.files.map((file) => file.name)).toEqual([
      'agent.md',
      'README.md',
      '.env.example',
      '.gitignore',
    ])
    expect(status.files.every((file) => !file.exists)).toBe(true)
  })

  it('detects the files that already exist', async () => {
    await writeFile(join(directory, 'README.md'), '# Existing readme\n')
    await writeFile(join(directory, '.gitignore'), 'node_modules/\n')

    const status = await inspectProject(project(directory))
    const exists = Object.fromEntries(
      status.files.map((file) => [file.name, file.exists]),
    )

    expect(exists).toEqual({
      'agent.md': false,
      'README.md': true,
      '.env.example': false,
      '.gitignore': true,
    })
  })

  it('handles a missing directory and no directory at all', async () => {
    const missing = await inspectProject(project(join(directory, 'gone')))
    expect(missing).toMatchObject({
      directoryExists: false,
      directory: join(directory, 'gone'),
    })
    expect(missing.files.every((file) => !file.exists)).toBe(true)

    const none = await inspectProject(project(null))
    expect(none).toMatchObject({ directory: null, directoryExists: false })
    expect(none.files.every((file) => !file.exists)).toBe(true)
  })
})

describe('createProjectFile', () => {
  it('writes a template with the project context', async () => {
    const status = await createProjectFile(project(directory), 'agent.md')
    const content = await readFile(join(directory, 'agent.md'), 'utf8')

    expect(content).toContain('# checkout-lab')
    expect(content).toContain('Mock checkout stack')
    expect(content).toContain('Run `make up`')
    expect(status.files.find((file) => file.name === 'agent.md')?.exists).toBe(
      true,
    )
  })

  it('never overwrites a file the user already edited', async () => {
    await writeFile(join(directory, 'README.md'), '# My own readme\n')

    await createProjectFile(project(directory), 'README.md')
    const content = await readFile(join(directory, 'README.md'), 'utf8')

    expect(content).toBe('# My own readme\n')
  })

  it('rejects unknown files and folders that do not exist', async () => {
    await expect(
      createProjectFile(project(directory), 'notes.md'),
    ).rejects.toThrow(/Unknown context file/)

    await expect(
      createProjectFile(project(null), 'README.md'),
    ).rejects.toThrow(/Choose a project folder/)

    await expect(
      createProjectFile(project(join(directory, 'gone')), 'README.md'),
    ).rejects.toThrow(/no longer exists/)
  })
})

describe('isUsableDirectory', () => {
  it('accepts a folder and rejects a file or a missing path', async () => {
    expect(await isUsableDirectory(directory)).toBe(true)

    const file = join(directory, 'README.md')
    await writeFile(file, '# readme\n')
    expect(await isUsableDirectory(file)).toBe(false)
    expect(await isUsableDirectory(join(directory, 'gone'))).toBe(false)
  })
})
