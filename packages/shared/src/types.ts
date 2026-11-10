/** Types shared by the Electron main process, the preload bridge and the UI. */

export type Environment = 'production' | 'staging' | 'development'

export type ProjectHealth = 'healthy' | 'degraded' | 'offline'

export type Project = {
  id: string
  name: string
  description: string
  environment: Environment
  health: ProjectHealth
  provider: string
  region: string
  createdAt: number
  lastActiveAt: number
}

export type AppInfo = {
  name: string
  version: string
  platform: string
  runtime: 'mock' | 'live'
  model?: string
}

export type CreateProjectInput = {
  name: string
  description: string
  environment: Environment
}

export type ChatStatus = 'planning' | 'thinking' | 'executing' | 'done'

export type ToolCall = {
  id: string
  name: string
  detail: string
  state: 'running' | 'done' | 'error'
}

export type TokenUsage = {
  inputTokens: number
  outputTokens: number
}

export type ChatEvent =
  | { type: 'status'; status: ChatStatus }
  | { type: 'tool'; tool: ToolCall }
  | { type: 'text'; delta: string }
  | { type: 'done'; usage?: TokenUsage }
  | { type: 'error'; message: string }

export type ChatRequest = {
  runId: string
  projectId: string
  message: string
  history: { role: 'user' | 'assistant'; content: string }[]
}

export type ChatEventEnvelope = {
  runId: string
  event: ChatEvent
}

export type RigApi = {
  getAppInfo: () => Promise<AppInfo>
  listProjects: () => Promise<Project[]>
  createProject: (input: CreateProjectInput) => Promise<Project>
  sendChat: (request: ChatRequest) => Promise<void>
  cancelChat: (runId: string) => Promise<void>
  onChatEvent: (listener: (payload: ChatEventEnvelope) => void) => () => void
}
