import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import type { WebContents } from 'electron'
import {
  mockAgentRun,
  seedProjects,
  type AppInfo,
  type ChatEvent,
  type ChatRequest,
  type CreateProjectInput,
  type Environment,
  type Project,
} from '@rig/shared'
import { probeAgent, streamAgentRun } from './agent-client'

const projects: Project[] = seedProjects()
const runs = new Map<string, AbortController>()

const environmentDefaults: Record<
  Environment,
  { provider: string; region: string }
> = {
  production: { provider: 'AWS', region: 'eu-central-1' },
  staging: { provider: 'GCP', region: 'europe-west4' },
  development: { provider: 'Local', region: 'kind-rig-dev' },
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0c0e11',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })

  window.on('ready-to-show', () => window.show())

  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void window.loadURL(devUrl)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return window
}

function registerIpc(): void {
  ipcMain.handle('app:info', async (): Promise<AppInfo> => {
    const agent = await probeAgent()
    return {
      name: 'Rig',
      version: app.getVersion(),
      platform: process.platform,
      runtime: agent.live ? 'live' : 'mock',
      model: agent.live ? agent.model : undefined,
    }
  })

  ipcMain.handle('projects:list', (): Project[] => [...projects])

  ipcMain.handle(
    'projects:create',
    (_event, input: CreateProjectInput): Project => {
      const name = input.name.trim()
      if (name.length < 2 || name.length > 48) {
        throw new Error('Project name must be between 2 and 48 characters.')
      }
      if (projects.some((project) => project.name === name)) {
        throw new Error(`A project named "${name}" already exists.`)
      }

      const defaults = environmentDefaults[input.environment]
      const project: Project = {
        id: `prj_${randomUUID()}`,
        name,
        description: input.description.trim() || 'No description yet.',
        environment: input.environment,
        health: 'healthy',
        provider: defaults.provider,
        region: defaults.region,
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
      }
      projects.unshift(project)
      return project
    },
  )

  ipcMain.handle(
    'chat:send',
    (event, request: ChatRequest): void => {
      const project = projects.find((item) => item.id === request.projectId)
      if (!project) throw new Error('Project not found.')
      if (runs.has(request.runId)) throw new Error('Run already in progress.')

      const controller = new AbortController()
      runs.set(request.runId, controller)
      void streamReply(event.sender, request, project, controller)
    },
  )

  ipcMain.handle('chat:cancel', (_event, runId: string): void => {
    runs.get(runId)?.abort()
    runs.delete(runId)
  })
}

async function streamReply(
  sender: WebContents,
  request: ChatRequest,
  project: Project,
  controller: AbortController,
): Promise<void> {
  let forwarded = false
  const send = (event: ChatEvent) => {
    if (sender.isDestroyed()) return
    forwarded = true
    sender.send('chat:event', { runId: request.runId, event })
  }

  try {
    // Prefer the live LangGraph service. It may be down or missing a key;
    // in that case fall back to the mock before anything reached the UI.
    try {
      for await (const event of streamAgentRun(
        request,
        project,
        controller.signal,
      )) {
        if (controller.signal.aborted) return
        send(event)
      }
      return
    } catch (error) {
      if (controller.signal.aborted) return
      if (forwarded) throw error
      console.warn('Live agent unavailable, using the mock runtime:', error)
    }

    for await (const event of mockAgentRun(
      request,
      project,
      controller.signal,
    )) {
      if (controller.signal.aborted) break
      send(event)
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      send({
        type: 'error',
        message: error instanceof Error ? error.message : 'The run failed.',
      })
    }
  } finally {
    runs.delete(request.runId)
  }
}

app.whenReady().then(() => {
  app.setName('Rig')
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
