import { access, mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  onboardingFiles,
  type OnboardingStatus,
  type Project,
} from '@rig/shared'

/**
 * Project onboarding on disk: scan the chosen folder for context files and
 * create the missing ones from templates. Main owns this because the renderer
 * has no filesystem access.
 */

const accessHint = 'Describe how to start the app and how to reach it.'

function accessBlock(project: Project): string {
  return project.accessNotes.trim() || accessHint
}

function agentGuide(project: Project): string {
  return `# ${project.name}

${project.description}

## What the agent should know

- Environment: ${project.environment}
- Platform: ${project.provider} · ${project.region}
- Workspace: ${project.directory ?? 'not set yet'}

## How to run and reach the app

${accessBlock(project)}

## Rules

- Read-only by default. Ask before any write or destructive command.
- Prefer the repository's existing scripts and Makefile targets over ad-hoc
  commands.
- Never print secrets; reference variables from the environment instead.
`
}

function readme(project: Project): string {
  return `# ${project.name}

${project.description}

## Getting started

${accessBlock(project)}

## Environment

Copy \`.env.example\` to \`.env\` and fill in the values. Never commit the real
file.

## Notes

Add the commands, ports and URLs a new teammate needs to run this project.
`
}

const envExample = `# Copy to .env and fill in real values. Never commit .env.
APP_URL=http://localhost:3000
PORT=3000

# Example secret; replace it and keep it out of git.
APP_SECRET=change-me
`

const gitignore = `# Dependencies and build output
node_modules/
dist/
out/
build/

# Local configuration and secrets
.env
.env.*
!.env.example

# Logs and editor leftovers
*.log
.DS_Store
`

function template(project: Project, file: string): string | null {
  switch (file) {
    case 'agent.md':
      return agentGuide(project)
    case 'README.md':
      return readme(project)
    case '.env.example':
      return envExample
    case '.gitignore':
      return gitignore
    default:
      return null
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Exposed to the update handler so a stale folder is rejected before saving. */
export function isUsableDirectory(path: string): Promise<boolean> {
  return isDirectory(path)
}

export async function inspectProject(project: Project): Promise<OnboardingStatus> {
  const directory = project.directory
  if (!directory) {
    return {
      directory: null,
      directoryExists: false,
      files: onboardingFiles.map((file) => ({ ...file, exists: false })),
    }
  }

  if (!(await isDirectory(directory))) {
    return {
      directory,
      directoryExists: false,
      files: onboardingFiles.map((file) => ({ ...file, exists: false })),
    }
  }

  const files = await Promise.all(
    onboardingFiles.map(async (file) => {
      let exists = false
      try {
        await access(join(directory, file.name))
        exists = true
      } catch {
        exists = false
      }
      return { ...file, exists }
    }),
  )

  return { directory, directoryExists: true, files }
}

export async function createProjectFile(
  project: Project,
  file: string,
): Promise<OnboardingStatus> {
  const content = template(project, file)
  if (!content) throw new Error('Unknown context file.')

  const directory = project.directory
  if (!directory) throw new Error('Choose a project folder first.')
  if (!(await isDirectory(directory))) {
    throw new Error('The project folder no longer exists.')
  }

  await mkdir(directory, { recursive: true })
  try {
    // `wx` refuses to overwrite an existing file: the user may have edited it.
    await writeFile(join(directory, file), content, { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }

  return inspectProject(project)
}
