import { contextBridge, ipcRenderer } from 'electron'
import type {
  Account,
  AppInfo,
  AuthConfig,
  ChatEventEnvelope,
  ChatRequest,
  CreateProjectInput,
  OnboardingStatus,
  PickedDirectory,
  Project,
  ProjectChart,
  ProjectDiagram,
  ProjectObservability,
  ProjectPermissions,
  ProjectStats,
  ProjectPermissionsState,
  RigApi,
  SignInInput,
  SignUpInput,
  SshSession,
  Thread,
  ThreadDetail,
  UpdateProjectInput,
} from '@rig/shared'

const api: RigApi = {
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),
  getAccount: (): Promise<Account | null> => ipcRenderer.invoke('account:get'),
  getAuthConfig: (): Promise<AuthConfig> =>
    ipcRenderer.invoke('account:config'),
  signIn: (input: SignInInput): Promise<Account> =>
    ipcRenderer.invoke('account:sign-in', input),
  signUp: (input: SignUpInput): Promise<Account> =>
    ipcRenderer.invoke('account:sign-up', input),
  signOut: (): Promise<void> => ipcRenderer.invoke('account:sign-out'),
  listProjects: (): Promise<Project[]> => ipcRenderer.invoke('projects:list'),
  createProject: (input: CreateProjectInput): Promise<Project> =>
    ipcRenderer.invoke('projects:create', input),
  pickProjectDirectory: (): Promise<PickedDirectory | null> =>
    ipcRenderer.invoke('projects:pick-directory'),
  inspectProject: (projectId: string): Promise<OnboardingStatus> =>
    ipcRenderer.invoke('projects:inspect', projectId),
  createProjectFile: (
    projectId: string,
    file: string,
  ): Promise<OnboardingStatus> =>
    ipcRenderer.invoke('projects:create-file', projectId, file),
  updateProject: (
    projectId: string,
    input: UpdateProjectInput,
  ): Promise<Project> =>
    ipcRenderer.invoke('projects:update', projectId, input),
  deleteProject: (projectId: string): Promise<void> =>
    ipcRenderer.invoke('projects:delete', projectId),
  getProjectPermissions: (
    projectId: string,
  ): Promise<ProjectPermissionsState> =>
    ipcRenderer.invoke('permissions:get', projectId),
  saveProjectPermissions: (
    projectId: string,
    input: ProjectPermissions,
  ): Promise<ProjectPermissionsState> =>
    ipcRenderer.invoke('permissions:save', projectId, input),
  getSshSession: (projectId: string): Promise<SshSession> =>
    ipcRenderer.invoke('ssh:get', projectId),
  connectSsh: (projectId: string): Promise<SshSession> =>
    ipcRenderer.invoke('ssh:connect', projectId),
  disconnectSsh: (projectId: string): Promise<SshSession> =>
    ipcRenderer.invoke('ssh:disconnect', projectId),
  onSshSession: (listener: (session: SshSession) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, session: SshSession) =>
      listener(session)
    ipcRenderer.on('ssh:session', handler)
    return () => ipcRenderer.removeListener('ssh:session', handler)
  },
  getThread: (projectId: string): Promise<ThreadDetail> =>
    ipcRenderer.invoke('threads:get', projectId),
  listThreads: (projectId: string): Promise<Thread[]> =>
    ipcRenderer.invoke('threads:list', projectId),
  createThread: (projectId: string): Promise<Thread> =>
    ipcRenderer.invoke('threads:create', projectId),
  getThreadById: (threadId: string): Promise<ThreadDetail> =>
    ipcRenderer.invoke('threads:get-by-id', threadId),
  getProjectCharts: (projectId: string): Promise<ProjectChart[]> =>
    ipcRenderer.invoke('projects:charts', projectId),
  getProjectStats: (projectId: string): Promise<ProjectStats[]> =>
    ipcRenderer.invoke('projects:stats', projectId),
  getProjectDiagrams: (projectId: string): Promise<ProjectDiagram[]> =>
    ipcRenderer.invoke('projects:diagrams', projectId),
  getProjectObservability: (projectId: string): Promise<ProjectObservability[]> =>
    ipcRenderer.invoke('projects:observability', projectId),
  sendChat: (request: ChatRequest): Promise<void> =>
    ipcRenderer.invoke('chat:send', request),
  cancelChat: (runId: string): Promise<void> =>
    ipcRenderer.invoke('chat:cancel', runId),
  respondToApproval: (
    runId: string,
    approvalId: string,
    decision: 'allow' | 'deny',
    scope: 'once' | 'run' | 'forever',
  ): Promise<void> =>
    ipcRenderer.invoke('chat:approve', runId, approvalId, decision, scope),
  onChatEvent: (listener: (payload: ChatEventEnvelope) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: ChatEventEnvelope) =>
      listener(payload)
    ipcRenderer.on('chat:event', handler)
    return () => ipcRenderer.removeListener('chat:event', handler)
  },
}

contextBridge.exposeInMainWorld('rig', api)
