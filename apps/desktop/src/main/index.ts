import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  shell,
} from 'electron'
import type { WebContents } from 'electron'
import {
  appendTranscriptEvent,
  applyPermissionRequest,
  isSshConfigured,
  mockAgentRun,
  seedProjects,
  type Account,
  type AppInfo,
  type ApprovalScope,
  type AuthConfig,
  type ChatEvent,
  type ChatRequest,
  type CreateProjectInput,
  type Environment,
  type OnboardingStatus,
  type PermissionRequest,
  type PickedDirectory,
  type Project,
  type ProjectChart,
  type ProjectDiagram,
  type ProjectObservability,
  type ProjectPermissions,
  type ProjectStats,
  type ProjectPermissionsState,
  type SignInInput,
  type SignUpInput,
  type SshSession,
  type Thread,
  type ThreadDetail,
  type ToolCall,
  type TranscriptBlock,
  type UpdateProjectInput,
} from '@rig/shared'
import {
  probeAgent,
  respondToApproval,
  streamAgentRun,
} from './agent-client'
import { AgentSidecar } from './agent-sidecar'
import {
  createProject as createProjectInApi,
  createRun as createRunInApi,
  createThread as createThreadInApi,
  deleteProject as deleteProjectInApi,
  finishRun as finishRunInApi,
  getAccount as getAccountFromApi,
  getAuthConfig as getAuthConfigFromApi,
  getProjectThread,
  getThread as getThreadFromApi,
  listProjectCharts,
  listProjectDiagrams,
  listProjectObservability,
  listProjectStats,
  listProjects as listProjectsFromApi,
  listThreads as listThreadsFromApi,
  signIn as signInToApi,
  signOut as signOutOfApi,
  signUp as signUpToApi,
  updateProject as updateProjectInApi,
} from './api-client'
import {
  createProjectFile,
  inspectProject,
  isUsableDirectory,
} from './project-setup'
import {
  inspectProjectPermissions,
  permissionsForRun,
  saveProjectPermissions,
} from './permissions'
import { SshSessions } from './ssh-session'

const runs = new Map<string, AbortController>()
/** Project that owns each active run, so deleting the project can stop it. */
const runProjects = new Map<string, string>()
/** Approval IDs seen per run, so cancel and errors fail closed. */
const pendingApprovals = new Map<string, Set<string>>()
/** Permission requests by approval ID, used to persist an "allow forever". */
const pendingPermissions = new Map<
  string,
  { project: Project; permission: PermissionRequest }
>()
/** Owns the local Python agent service; a remote URL is left alone. */
const agentSidecar = new AgentSidecar()

/** Session plaques are pushed to every window; the renderer shows the active one. */
const sshSessions = new SshSessions((session: SshSession) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('ssh:session', session)
    }
  }
})

/** Last known projects. API-backed, seeded with the demo set when unavailable. */
let projects: Project[] = []
/** Threads already loaded from the API, keyed by thread. */
const threadCache = new Map<string, ThreadDetail>()
let apiAvailable: boolean | null = null

const environmentDefaults: Record<
  Environment,
  { provider: string; region: string }
> = {
  production: { provider: 'AWS', region: 'eu-central-1' },
  staging: { provider: 'GCP', region: 'europe-west4' },
  development: { provider: 'Local', region: 'kind-rig-dev' },
}

function rememberProjects(list: Project[]): Project[] {
  projects = list
  return list
}

function replaceProject(updated: Project): Project {
  projects = projects.map((project) =>
    project.id === updated.id ? updated : project,
  )
  return updated
}

/**
 * A different account sees different rows. Abort in-flight runs, then drop the
 * caches so the renderer reloads projects and threads for the new identity.
 */
function resetWorkspaceState(): void {
  for (const controller of runs.values()) controller.abort()
  runs.clear()
  runProjects.clear()
  pendingApprovals.clear()
  pendingPermissions.clear()
  projects = []
  threadCache.clear()
  apiAvailable = null
  sshSessions.reset()
}

/**
 * A newly created account has an empty workspace. Seed the same demo projects
 * the desktop used before persistence, once, so first launch still shows
 * something useful.
 */
async function seedApiProjects(): Promise<Project[]> {
  const seeded: Project[] = []
  for (const project of seedProjects()) {
    seeded.push(
      await createProjectInApi({
        name: project.name,
        description: project.description,
        environment: project.environment,
      }),
    )
  }
  return seeded
}

async function loadProjects(): Promise<Project[]> {
  try {
    let list = await listProjectsFromApi()
    if (list.length === 0) list = await seedApiProjects()
    apiAvailable = true
    return rememberProjects(list)
  } catch (error) {
    if (apiAvailable !== false) {
      console.warn('API unavailable, keeping projects in memory:', error)
    }
    apiAvailable = false
    if (projects.length === 0) rememberProjects(seedProjects())
    return projects
  }
}

async function ensureProject(projectId: string): Promise<Project | undefined> {
  let project = projects.find((item) => item.id === projectId)
  if (!project) {
    await loadProjects()
    project = projects.find((item) => item.id === projectId)
  }
  return project
}

async function loadThread(projectId: string): Promise<ThreadDetail> {
  try {
    const detail = await getProjectThread(projectId)
    threadCache.set(detail.thread.id, detail)
    apiAvailable = true
    return detail
  } catch (error) {
    if (apiAvailable !== false) {
      console.warn('Could not load the thread from the API:', error)
    }
    apiAvailable = false
    const timestamp = Date.now()
    return {
      thread: {
        id: `local_${projectId}`,
        projectId,
        title: 'New conversation',
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      messages: [],
      runs: [],
    }
  }
}

async function loadThreadById(threadId: string): Promise<ThreadDetail> {
  const cached = threadCache.get(threadId)
  if (cached) return cached

  const detail = await getThreadFromApi(threadId)
  threadCache.set(threadId, detail)
  apiAvailable = true
  return detail
}

async function listProjectThreads(projectId: string): Promise<Thread[]> {
  const threads = await listThreadsFromApi(projectId)
  apiAvailable = true
  return threads
}

async function createProjectThread(projectId: string): Promise<Thread> {
  const thread = await createThreadInApi(projectId)
  apiAvailable = true
  return thread
}

const MIN_ZOOM_LEVEL = -2
const MAX_ZOOM_LEVEL = 4
const ZOOM_STEP = 0.5

/**
 * Ctrl/Cmd + `+` / `-` / `0` zoom. Handled here because the hidden application
 * menu has no working view accelerators on every keyboard layout.
 */
function registerZoomShortcuts(window: BrowserWindow): void {
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return
    if (!input.control && !input.meta) return
    if (input.alt) return

    const contents = window.webContents
    let level: number
    switch (input.key) {
      case '=':
      case '+':
        level = contents.getZoomLevel() + ZOOM_STEP
        break
      case '-':
      case '_':
        level = contents.getZoomLevel() - ZOOM_STEP
        break
      case '0':
        level = 0
        break
      default:
        return
    }

    event.preventDefault()
    contents.setZoomLevel(
      Math.min(MAX_ZOOM_LEVEL, Math.max(MIN_ZOOM_LEVEL, level)),
    )
  })
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#08090a' : '#f6f7f9',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })

  window.on('ready-to-show', () => window.show())
  registerZoomShortcuts(window)

  // A preload that fails to execute leaves the renderer without `window.rig`
  // and the app would only show a blank window. Keep the reason in the dev log.
  window.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error(`Preload failed: ${preloadPath}`, error)
  })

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
      models: agent.live ? agent.models : undefined,
      contextWindow: agent.contextWindow,
    }
  })

  ipcMain.handle(
    'account:get',
    (): Promise<Account | null> => getAccountFromApi(),
  )

  ipcMain.handle(
    'account:config',
    (): Promise<AuthConfig> => getAuthConfigFromApi(),
  )

  ipcMain.handle(
    'account:sign-in',
    async (_event, input: SignInInput): Promise<Account> => {
      const email =
        typeof input?.email === 'string' ? input.email.trim() : ''
      const password =
        typeof input?.password === 'string' ? input.password : ''
      if (!email || !password) {
        throw new Error('Email and password are required.')
      }

      const account = await signInToApi({ email, password })
      resetWorkspaceState()
      return account
    },
  )

  ipcMain.handle(
    'account:sign-up',
    async (_event, input: SignUpInput): Promise<Account> => {
      const name = typeof input?.name === 'string' ? input.name.trim() : ''
      const email =
        typeof input?.email === 'string' ? input.email.trim() : ''
      const password =
        typeof input?.password === 'string' ? input.password : ''
      if (name.length < 2) {
        throw new Error('Name must be at least 2 characters.')
      }
      if (!email || !password) {
        throw new Error('Email and password are required.')
      }
      if (password.length < 8) {
        throw new Error('Password must be at least 8 characters.')
      }

      const account = await signUpToApi({ name, email, password })
      resetWorkspaceState()
      return account
    },
  )

  ipcMain.handle('account:sign-out', async (): Promise<void> => {
    await signOutOfApi()
    resetWorkspaceState()
  })

  ipcMain.handle('projects:list', (): Promise<Project[]> => loadProjects())

  ipcMain.handle(
    'projects:create',
    async (_event, input: CreateProjectInput): Promise<Project> => {
      const name = input.name.trim()
      if (name.length < 2 || name.length > 48) {
        throw new Error('Project name must be between 2 and 48 characters.')
      }
      if (projects.some((project) => project.name === name)) {
        throw new Error(`A project named "${name}" already exists.`)
      }
      const directory =
        typeof input.directory === 'string' ? input.directory.trim() : ''
      if (!directory) {
        throw new Error('Choose the project folder first.')
      }
      if (!(await isUsableDirectory(directory))) {
        throw new Error('The selected folder is no longer available.')
      }
      if (
        projects.some(
          (project) =>
            project.directory &&
            project.directory.toLowerCase() === directory.toLowerCase(),
        )
      ) {
        throw new Error('A project already uses this folder.')
      }

      const payload: CreateProjectInput = {
        name,
        description: input.description.trim() || 'No description yet.',
        environment: input.environment,
        directory,
      }

      try {
        const project = await createProjectInApi(payload)
        apiAvailable = true
        rememberProjects([project, ...projects])
        return project
      } catch (error) {
        if (apiAvailable !== false) {
          console.warn('Could not create the project in the API:', error)
        }
        apiAvailable = false
        const defaults = environmentDefaults[input.environment]
        const project: Project = {
          id: `prj_${randomUUID()}`,
          name,
          description: payload.description,
          environment: input.environment,
          health: 'healthy',
          provider: defaults.provider,
          region: defaults.region,
          directory,
          accessNotes: '',
          onboardingCompletedAt: null,
          createdAt: Date.now(),
          lastActiveAt: Date.now(),
        }
        rememberProjects([project, ...projects])
        return project
      }
    },
  )

  ipcMain.handle(
    'projects:pick-directory',
    async (): Promise<PickedDirectory | null> => {
      const result = await dialog.showOpenDialog({
        title: 'Choose the project folder',
        buttonLabel: 'Use this folder',
        properties: ['openDirectory', 'createDirectory'],
      })
      const path = result.filePaths[0]
      if (result.canceled || !path) return null
      return { path, name: basename(path) }
    },
  )

  ipcMain.handle(
    'projects:inspect',
    async (_event, projectId: string): Promise<OnboardingStatus> => {
      const project = await ensureProject(projectId)
      if (!project) throw new Error('Project not found.')
      return inspectProject(project)
    },
  )

  ipcMain.handle(
    'projects:create-file',
    async (
      _event,
      projectId: string,
      file: string,
    ): Promise<OnboardingStatus> => {
      const project = await ensureProject(projectId)
      if (!project) throw new Error('Project not found.')
      if (typeof file !== 'string') throw new Error('Unknown context file.')
      return createProjectFile(project, file)
    },
  )

  ipcMain.handle(
    'projects:update',
    async (
      _event,
      projectId: string,
      input: UpdateProjectInput,
    ): Promise<Project> => {
      const current = await ensureProject(projectId)
      if (!current) throw new Error('Project not found.')

      const patch: UpdateProjectInput = {}
      let folderChanged = false
      if (input?.directory !== undefined) {
        folderChanged = true
        if (input.directory === null) {
          patch.directory = null
        } else {
          const directory = input.directory.trim()
          if (!directory) throw new Error('Choose a project folder.')
          if (!(await isUsableDirectory(directory))) {
            throw new Error('The selected folder is no longer available.')
          }
          patch.directory = directory
        }
      }
      if (typeof input?.accessNotes === 'string') {
        patch.accessNotes = input.accessNotes.slice(0, 4000)
      }
      if (input?.complete === true) patch.complete = true

      const fallback = (): Project => {
        const updated: Project = {
          ...current,
          directory:
            patch.directory === undefined ? current.directory : patch.directory,
          accessNotes: patch.accessNotes ?? current.accessNotes,
          onboardingCompletedAt:
            patch.complete === true
              ? (current.onboardingCompletedAt ?? Date.now())
              : current.onboardingCompletedAt,
        }
        return replaceProject(updated)
      }

      // A new folder has its own permissions file and therefore its own target.
      if (folderChanged) sshSessions.disconnect(projectId)

      try {
        const project = await updateProjectInApi(projectId, patch)
        apiAvailable = true
        return replaceProject(project)
      } catch (error) {
        if (apiAvailable !== false) {
          console.warn('Could not update the project in the API:', error)
        }
        apiAvailable = false
        return fallback()
      }
    },
  )

  ipcMain.handle(
    'projects:delete',
    async (_event, projectId: string): Promise<void> => {
      if (typeof projectId !== 'string' || !projectId) {
        throw new Error('A project is required.')
      }
      if (!projects.some((project) => project.id === projectId)) {
        throw new Error('Project not found.')
      }

      try {
        await deleteProjectInApi(projectId)
        apiAvailable = true
      } catch (error) {
        // An offline workspace only has in-memory projects; anything the API
        // owns must be deleted there before the local copy disappears.
        if (apiAvailable !== false) throw error
        apiAvailable = false
      }

      for (const [runId, owner] of [...runProjects]) {
        if (owner !== projectId) continue
        runs.get(runId)?.abort()
        runs.delete(runId)
        runProjects.delete(runId)
      }
      for (const [threadId, detail] of [...threadCache]) {
        if (detail.thread.projectId === projectId) threadCache.delete(threadId)
      }
      void sshSessions.disconnect(projectId)
      projects = projects.filter((project) => project.id !== projectId)
    },
  )

  ipcMain.handle(
    'permissions:get',
    async (
      _event,
      projectId: string,
    ): Promise<ProjectPermissionsState> => {
      const project = await ensureProject(projectId)
      if (!project) throw new Error('Project not found.')
      return inspectProjectPermissions(project)
    },
  )

  ipcMain.handle(
    'permissions:save',
    async (
      _event,
      projectId: string,
      input: ProjectPermissions,
    ): Promise<ProjectPermissionsState> => {
      const project = await ensureProject(projectId)
      if (!project) throw new Error('Project not found.')

      const before = await inspectProjectPermissions(project)
      const state = await saveProjectPermissions(project, input)
      const previous = before.config.ssh
      const next = state.config.ssh
      // A changed target makes the old session meaningless. Other permission
      // edits leave a healthy session alone.
      if (
        !isSshConfigured(next) ||
        previous.host !== next.host ||
        previous.user !== next.user ||
        previous.port !== next.port ||
        previous.workspace !== next.workspace ||
        previous.identityFile !== next.identityFile ||
        previous.knownHosts !== next.knownHosts
      ) {
        sshSessions.disconnect(projectId)
      }
      return state
    },
  )

  ipcMain.handle(
    'ssh:get',
    async (_event, projectId: string): Promise<SshSession> => {
      const project = await ensureProject(projectId)
      if (!project) throw new Error('Project not found.')
      return sshSessions.ensure(project)
    },
  )

  ipcMain.handle(
    'ssh:connect',
    async (_event, projectId: string): Promise<SshSession> => {
      const project = await ensureProject(projectId)
      if (!project) throw new Error('Project not found.')
      return sshSessions.connect(project)
    },
  )

  ipcMain.handle(
    'ssh:disconnect',
    async (_event, projectId: string): Promise<SshSession> => {
      if (typeof projectId !== 'string') {
        throw new Error('A project is required.')
      }
      return sshSessions.disconnect(projectId)
    },
  )

  ipcMain.handle(
    'threads:get',
    (_event, projectId: string): Promise<ThreadDetail> =>
      loadThread(projectId),
  )

  ipcMain.handle(
    'threads:list',
    async (_event, projectId: string): Promise<Thread[]> => {
      if (typeof projectId !== 'string') {
        throw new Error('A project is required.')
      }
      return listProjectThreads(projectId)
    },
  )

  ipcMain.handle(
    'threads:create',
    async (_event, projectId: string): Promise<Thread> => {
      if (typeof projectId !== 'string') {
        throw new Error('A project is required.')
      }
      return createProjectThread(projectId)
    },
  )

  ipcMain.handle(
    'threads:get-by-id',
    async (_event, threadId: string): Promise<ThreadDetail> => {
      if (typeof threadId !== 'string') {
        throw new Error('A thread is required.')
      }
      return loadThreadById(threadId)
    },
  )

  ipcMain.handle(
    'projects:charts',
    async (_event, projectId: string): Promise<ProjectChart[]> => {
      if (typeof projectId !== 'string') {
        throw new Error('A project is required.')
      }
      return listProjectCharts(projectId)
    },
  )

  ipcMain.handle(
    'projects:stats',
    async (_event, projectId: string): Promise<ProjectStats[]> => {
      if (typeof projectId !== 'string') {
        throw new Error('A project is required.')
      }
      return listProjectStats(projectId)
    },
  )

  ipcMain.handle(
    'projects:observability',
    async (_event, projectId: string): Promise<ProjectObservability[]> => {
      if (typeof projectId !== 'string') {
        throw new Error('A project is required.')
      }
      return listProjectObservability(projectId)
    },
  )

  ipcMain.handle(
    'projects:diagrams',
    async (_event, projectId: string): Promise<ProjectDiagram[]> => {
      if (typeof projectId !== 'string') {
        throw new Error('A project is required.')
      }
      return listProjectDiagrams(projectId)
    },
  )

  ipcMain.handle(
    'chat:send',
    async (event, request: ChatRequest): Promise<void> => {
      const project = await ensureProject(request.projectId)
      if (!project) throw new Error('Project not found.')
      if (runs.has(request.runId)) throw new Error('Run already in progress.')

      const controller = new AbortController()
      runs.set(request.runId, controller)
      runProjects.set(request.runId, project.id)
      void streamReply(event.sender, request, project, controller)
    },
  )

  ipcMain.handle('chat:cancel', async (_event, runId: string): Promise<void> => {
    const approvals = [...(pendingApprovals.get(runId) ?? [])]
    await Promise.allSettled(
      approvals.map((approvalId) =>
        respondToApproval(runId, approvalId, 'deny', 'once'),
      ),
    )
    pendingApprovals.delete(runId)
    for (const approvalId of approvals) pendingPermissions.delete(approvalId)
    runs.get(runId)?.abort()
    runs.delete(runId)
    runProjects.delete(runId)
  })

  ipcMain.handle(
    'chat:approve',
    async (
      _event,
      runId: string,
      approvalId: string,
      decision: 'allow' | 'deny',
      scope: ApprovalScope,
    ): Promise<void> => {
      if (typeof runId !== 'string' || typeof approvalId !== 'string') {
        throw new Error('An approval decision needs a run and approval ID.')
      }
      if (decision !== 'allow' && decision !== 'deny') {
        throw new Error('Unknown approval decision.')
      }

      const permission = pendingPermissions.get(approvalId)
      let safeScope: ApprovalScope = 'once'
      if (decision === 'allow') {
        if (scope === 'forever') {
          if (!permission) {
            throw new Error('This action cannot be granted permanently.')
          }
          safeScope = 'forever'
        } else if (scope === 'run') {
          safeScope = 'run'
        }
      }

      // Persist before answering the agent: if the file write fails, the tool
      // must not continue on a promise the project did not record.
      if (safeScope === 'forever' && permission) {
        const state = await inspectProjectPermissions(permission.project)
        if (state.error && state.exists) throw new Error(state.error)
        const next = applyPermissionRequest(state.config, permission.permission)
        await saveProjectPermissions(permission.project, next)
        if (isSshConfigured(next.ssh)) void sshSessions.ensure(permission.project)
      }

      await respondToApproval(runId, approvalId, decision, safeScope)
    },
  )
}

async function streamReply(
  sender: WebContents,
  request: ChatRequest,
  project: Project,
  controller: AbortController,
): Promise<void> {
  const events: ChatEvent[] = []
  let forwarded = false
  let content = ''
  let usage: { inputTokens: number; outputTokens: number } | null = null
  let blocks: TranscriptBlock[] = []
  const tools = new Map<string, ToolCall>()

  const send = (event: ChatEvent) => {
    events.push(event)
    blocks = appendTranscriptEvent(blocks, event)
    if (event.type === 'text') content += event.delta
    if (event.type === 'tool') tools.set(event.tool.id, event.tool)
    if (event.type === 'approval') {
      const seen = pendingApprovals.get(request.runId) ?? new Set<string>()
      seen.add(event.approval.id)
      pendingApprovals.set(request.runId, seen)
      if (event.approval.permission) {
        pendingPermissions.set(event.approval.id, {
          project,
          permission: event.approval.permission,
        })
      }
    }
    if (event.type === 'approval_result') {
      pendingApprovals.get(request.runId)?.delete(event.result.id)
      pendingPermissions.delete(event.result.id)
    }
    if (event.type === 'tool_output') {
      for (const [id, tool] of [...tools.entries()].reverse()) {
        if (tool.name !== event.name || tool.state !== 'running') continue
        const output = (tool.output ?? '') + event.delta
        tools.set(id, {
          ...tool,
          output: output.length > 24_000 ? output.slice(-24_000) : output,
        })
        break
      }
    }
    if (event.type === 'done' && event.usage) usage = event.usage
    if (sender.isDestroyed()) return
    forwarded = true
    sender.send('chat:event', { runId: request.runId, event })
  }

  // Persist the run before streaming starts, so the user message is not lost
  // even if the window closes mid-answer.
  let threadId: string | null = request.threadId ?? null
  try {
    if (!threadId) {
      const detail = await loadThread(project.id)
      if (!detail.thread.id.startsWith('local_')) threadId = detail.thread.id
    }
    if (threadId) {
      const withRun = await createRunInApi({
        runId: request.runId,
        projectId: project.id,
        threadId,
        message: request.message,
        userMessageId: request.userMessageId,
        assistantMessageId: request.assistantMessageId,
        runtime: process.env.OPENCODE_API_KEY ? 'live' : 'mock',
        model: request.model ?? process.env.AGENT_MODEL,
        compact: request.compact ?? false,
      })
      threadCache.set(threadId, withRun)
    }
  } catch (error) {
    console.warn('Could not persist the new run:', error)
    threadId = null
  }

  let status: 'done' | 'error' | 'cancelled' = 'done'
  let errorMessage: string | null = null

  // The permissions file is read on every run, so a toggle takes effect on
  // the next message without restarting the agent service.
  const permissions = await permissionsForRun(project)
  // Reconnect a saved target before the first tool call can need it. The check
  // runs in the background; a down host surfaces in the session plaque instead
  // of delaying the chat.
  if (isSshConfigured(permissions.ssh)) {
    void sshSessions.ensure(project)
  }

  try {
    // Prefer the live LangGraph service. It may be down or missing a key;
    // in that case fall back to the mock before anything reached the UI.
    // Earlier diagrams and visuals travel with the request: the agent gets a
    // compact summary in its prompt and can read the full specs back with
    // read_diagrams, read_charts and read_stats before drawing a new one.
    let diagrams = request.diagrams ?? []
    let charts = request.charts ?? []
    let stats = request.stats ?? []
    let observability = request.observability ?? []
    try {
      ;[diagrams, charts, stats, observability] = await Promise.all([
        listProjectDiagrams(project.id),
        listProjectCharts(project.id),
        listProjectStats(project.id),
        listProjectObservability(project.id),
      ])
    } catch (error) {
      console.warn('Could not load the saved project visuals:', error)
    }
    const agentRequest: ChatRequest = {
      ...request,
      diagrams,
      charts,
      stats,
      observability,
    }
    let useMock = false
    try {
      for await (const event of streamAgentRun(
        agentRequest,
        project,
        permissions,
        controller.signal,
      )) {
        if (controller.signal.aborted) break
        send(event)
      }
    } catch (error) {
      if (controller.signal.aborted) {
        // Cancellation is expected: finalize below as `cancelled`.
      } else if (forwarded) {
        throw error
      } else {
        console.warn('Live agent unavailable, using the mock runtime:', error)
        useMock = true
      }
    }

    if (useMock && !controller.signal.aborted) {
      for await (const event of mockAgentRun(
        request,
        project,
        controller.signal,
      )) {
        if (controller.signal.aborted) break
        send(event)
      }
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      status = 'error'
      errorMessage =
        error instanceof Error ? error.message : 'The run failed.'
      send({ type: 'error', message: errorMessage })
    }
  } finally {
    const approvals = [...(pendingApprovals.get(request.runId) ?? [])]
    pendingApprovals.delete(request.runId)
    for (const approvalId of approvals) pendingPermissions.delete(approvalId)
    if (approvals.length > 0) {
      // Fail closed: a stream that ended with a pending card must not leave
      // the tool waiting on the agent.
      void Promise.allSettled(
        approvals.map((approvalId) =>
          respondToApproval(request.runId, approvalId, 'deny', 'once'),
        ),
      )
    }
    runs.delete(request.runId)
    runProjects.delete(request.runId)
  }

  if (controller.signal.aborted) {
    status = 'cancelled'
  }

  if (threadId) {
    const persisted =
      status === 'error' && errorMessage
        ? `${content}\n\n> **Runtime error:** ${errorMessage}`.trim()
        : content
    try {
      const updated = await finishRunInApi({
        runId: request.runId,
        status,
        content: persisted,
        error: errorMessage,
        usage,
        tools: [...tools.values()],
        blocks,
        events,
      })
      if (updated) threadCache.delete(threadId)
    } catch (error) {
      console.warn('Could not persist the finished run:', error)
    }
  }
}

app.whenReady().then(() => {
  app.setName('Rig')
  // Start the local agent in the background: the window opens immediately and
  // the runtime badge stays on mock until `/health` answers.
  void agentSidecar.start()
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

let quitting = false
app.on('before-quit', (event) => {
  if (quitting) return
  quitting = true
  // Stop the child before the process exits; never leave an orphan uvicorn.
  event.preventDefault()
  void agentSidecar.stop().finally(() => app.quit())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
