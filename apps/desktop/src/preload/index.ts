import { contextBridge, ipcRenderer } from 'electron'
import type {
  AppInfo,
  ChatEventEnvelope,
  ChatRequest,
  CreateProjectInput,
  Project,
  RigApi,
} from '@rig/shared'

const api: RigApi = {
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),
  listProjects: (): Promise<Project[]> => ipcRenderer.invoke('projects:list'),
  createProject: (input: CreateProjectInput): Promise<Project> =>
    ipcRenderer.invoke('projects:create', input),
  sendChat: (request: ChatRequest): Promise<void> =>
    ipcRenderer.invoke('chat:send', request),
  cancelChat: (runId: string): Promise<void> =>
    ipcRenderer.invoke('chat:cancel', runId),
  onChatEvent: (listener: (payload: ChatEventEnvelope) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: ChatEventEnvelope) =>
      listener(payload)
    ipcRenderer.on('chat:event', handler)
    return () => ipcRenderer.removeListener('chat:event', handler)
  },
}

contextBridge.exposeInMainWorld('rig', api)
