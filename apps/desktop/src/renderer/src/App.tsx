import { useEffect, useRef, useState } from 'react'
import type {
  Account,
  AppInfo,
  AuthConfig,
  ChatEvent,
  CreateProjectInput,
  Project,
  SshSession,
  ThreadDetail,
} from '@rig/shared'
import { AccountDialog } from '@/components/AccountDialog'
import { ChatPanel } from '@/components/chat/ChatPanel'
import { LoginScreen } from '@/components/LoginScreen'
import { NewProjectDialog } from '@/components/NewProjectDialog'
import { OnboardingDialog } from '@/components/OnboardingDialog'
import { DiagramsPage } from '@/components/pages/DiagramsPage'
import { ObservabilityPage } from '@/components/pages/ObservabilityPage'
import { OverviewPage } from '@/components/pages/OverviewPage'
import { PermissionsPage } from '@/components/pages/PermissionsPage'
import { RecentActionsPage } from '@/components/pages/RecentActionsPage'
import { SettingsPage } from '@/components/pages/SettingsPage'
import { Sidebar } from '@/components/Sidebar'
import {
  type ActiveRun,
  type UiMessage,
  type WorkspacePage,
} from '@/lib/types'

export default function App() {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  // `undefined` means "checking the stored session"; `null` means signed out.
  const [account, setAccount] = useState<Account | null | undefined>(undefined)
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [page, setPage] = useState<WorkspacePage>('chat')
  const [threads, setThreads] = useState<Record<string, UiMessage[]>>({})
  const [sshSessions, setSshSessions] = useState<Record<string, SshSession>>({})
  const [run, setRun] = useState<ActiveRun | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [onboardingId, setOnboardingId] = useState<string | null>(null)
  const targets = useRef(
    new Map<string, { projectId: string; assistantId: string }>(),
  )
  const loadedThreads = useRef(new Set<string>())

  useEffect(() => {
    void Promise.all([
      window.rig.getAppInfo(),
      window.rig.getAccount().catch(() => null),
      window.rig.getAuthConfig().catch(() => null),
    ])
      .then(async ([info, session, config]) => {
        setAppInfo(info)
        setAuthConfig(config)
        setAccount(session)
        if (!session) return

        const list = await window.rig.listProjects()
        setProjects(list)
        setActiveId(list[0]?.id ?? null)
      })
      .catch((error: unknown) => {
        console.error('Could not load the Rig workspace', error)
        setAccount((current) => current ?? null)
      })
  }, [])

  // Persisted threads arrive from the API; a new project starts empty and is
  // marked as loaded so this effect does not fetch it again.
  useEffect(() => {
    if (!activeId || loadedThreads.current.has(activeId)) return
    loadedThreads.current.add(activeId)

    void window.rig
      .getThread(activeId)
      .then((detail: ThreadDetail) => {
        setThreads((previous) => {
          if ((previous[activeId] ?? []).length > 0) return previous
          return {
            ...previous,
            [activeId]: detail.messages.map((message) => ({
              id: message.id,
              role: message.role,
              content: message.content,
              createdAt: message.createdAt,
              tools: message.tools,
              status: message.status,
              usage: message.usage,
              streaming: false,
            })),
          }
        })
      })
      .catch((error: unknown) => {
        loadedThreads.current.delete(activeId)
        console.error('Could not load the thread', error)
      })
  }, [activeId])

  // Session changes come from main: connecting, connected, failed, closed.
  useEffect(() => {
    const unsubscribe = window.rig.onSshSession((session) => {
      setSshSessions((previous) => ({
        ...previous,
        [session.projectId]: session,
      }))
    })
    return unsubscribe
  }, [])

  // Opening a project reconnects a saved SSH target and restores the plaque.
  useEffect(() => {
    if (!activeId) return
    let cancelled = false
    void window.rig
      .getSshSession(activeId)
      .then((session) => {
        if (cancelled) return
        setSshSessions((previous) => ({
          ...previous,
          [session.projectId]: session,
        }))
      })
      .catch((error: unknown) => {
        console.error('Could not read the SSH session', error)
      })
    return () => {
      cancelled = true
    }
  }, [activeId])

  useEffect(() => {
    const unsubscribe = window.rig.onChatEvent(
      ({ runId, event }: { runId: string; event: ChatEvent }) => {
        const target = targets.current.get(runId)
        if (!target) return

        const patch = (update: (message: UiMessage) => UiMessage) => {
          setThreads((previous) => {
            const list = previous[target.projectId]
            if (!list) return previous
            return {
              ...previous,
              [target.projectId]: list.map((message) =>
                message.id === target.assistantId ? update(message) : message,
              ),
            }
          })
        }

        switch (event.type) {
          case 'status':
            patch((message) => ({ ...message, status: event.status }))
            break
          case 'tool':
            patch((message) => {
              const tools = message.tools ?? []
              const index = tools.findIndex(
                (tool) => tool.id === event.tool.id,
              )
              const next =
                index === -1
                  ? [...tools, event.tool]
                  : tools.map((tool) =>
                      tool.id === event.tool.id ? event.tool : tool,
                    )
              return { ...message, tools: next }
            })
            break
          case 'tool_output':
            patch((message) => {
              const tools = message.tools ?? []
              let target = -1
              for (let index = tools.length - 1; index >= 0; index -= 1) {
                const candidate = tools[index]
                if (
                  candidate?.name === event.name &&
                  candidate.state === 'running'
                ) {
                  target = index
                  break
                }
              }
              if (target === -1) return message
              return {
                ...message,
                tools: tools.map((tool, index) => {
                  if (index !== target) return tool
                  const output = (tool.output ?? '') + event.delta
                  return {
                    ...tool,
                    output:
                      output.length > 24_000
                        ? output.slice(-24_000)
                        : output,
                  }
                }),
              }
            })
            break
          case 'approval':
            patch((message) => ({
              ...message,
              approvals: [
                ...(message.approvals ?? []),
                { request: event.approval },
              ],
              tools: (message.tools ?? []).map((tool) =>
                tool.name === event.approval.tool && tool.state === 'running'
                  ? { ...tool, state: 'waiting' as const }
                  : tool,
              ),
            }))
            break
          case 'approval_result':
            patch((message) => {
              const approvals = message.approvals ?? []
              const entry = approvals.find(
                (item) => item.request.id === event.result.id,
              )
              return {
                ...message,
                approvals: approvals.map((item) =>
                  item.request.id === event.result.id
                    ? { ...item, result: event.result }
                    : item,
                ),
                tools: entry
                  ? (message.tools ?? []).map((tool) =>
                      tool.name === entry.request.tool &&
                      tool.state === 'waiting'
                        ? { ...tool, state: 'running' as const }
                        : tool,
                    )
                  : message.tools,
              }
            })
            window.setTimeout(() => {
              patch((message) => ({
                ...message,
                approvals: (message.approvals ?? []).filter(
                  (entry) => entry.request.id !== event.result.id,
                ),
              }))
            }, 4000)
            break
          case 'artifact':
            patch((message) => ({
              ...message,
              artifacts: [...(message.artifacts ?? []), event.artifact],
            }))
            break
          case 'chart':
            patch((message) => ({
              ...message,
              charts: [...(message.charts ?? []), event.chart],
            }))
            break
          case 'text':
            patch((message) => ({
              ...message,
              content: message.content + event.delta,
            }))
            break
          case 'done':
            patch((message) => ({
              ...message,
              streaming: false,
              status: 'done',
              usage: event.usage ?? message.usage,
            }))
            targets.current.delete(runId)
            setRun((current) => (current?.runId === runId ? null : current))
            break
          case 'error': {
            const note = `> **Runtime error:** ${event.message}`
            patch((message) => ({
              ...message,
              streaming: false,
              status: 'done',
              content: message.content
                ? `${message.content}\n\n${note}`
                : note,
            }))
            targets.current.delete(runId)
            setRun((current) => (current?.runId === runId ? null : current))
            break
          }
        }
      },
    )

    return unsubscribe
  }, [])

  useEffect(() => {
    if (!account) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        setDialogOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [account])

  const activeProject =
    projects.find((project) => project.id === activeId) ?? null
  const onboardingProject =
    projects.find((project) => project.id === onboardingId) ?? null
  const activeMessages = activeId ? (threads[activeId] ?? []) : []
  const activeSsh = activeId ? (sshSessions[activeId] ?? null) : null

  const reconnectSsh = async () => {
    if (!activeId) return
    try {
      const session = await window.rig.connectSsh(activeId)
      setSshSessions((previous) => ({
        ...previous,
        [session.projectId]: session,
      }))
    } catch (error) {
      console.error('Could not reconnect SSH', error)
    }
  }

  const closeSsh = async () => {
    if (!activeId) return
    try {
      const session = await window.rig.disconnectSsh(activeId)
      setSshSessions((previous) => ({
        ...previous,
        [session.projectId]: session,
      }))
    } catch (error) {
      console.error('Could not close the SSH session', error)
    }
  }

  const sendMessage = async (text: string) => {
    if (!activeProject || run) return

    const history = (threads[activeProject.id] ?? [])
      .filter((message) => message.content.trim().length > 0)
      .slice(-20)
      .map((message) => ({
        role: message.role,
        content: message.content,
      }))

    const runId = crypto.randomUUID()
    const userMessage: UiMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
      createdAt: Date.now(),
    }
    const assistantMessage: UiMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      tools: [],
      approvals: [],
      status: 'planning',
      streaming: true,
    }

    setThreads((previous) => ({
      ...previous,
      [activeProject.id]: [
        ...(previous[activeProject.id] ?? []),
        userMessage,
        assistantMessage,
      ],
    }))
    targets.current.set(runId, {
      projectId: activeProject.id,
      assistantId: assistantMessage.id,
    })
    setRun({
      runId,
      projectId: activeProject.id,
      assistantId: assistantMessage.id,
    })

    // The agent may have started after the window did; refresh the runtime
    // badge so a live run does not stay labelled as mock.
    void window.rig
      .getAppInfo()
      .then(setAppInfo)
      .catch(() => undefined)

    try {
      await window.rig.sendChat({
        runId,
        projectId: activeProject.id,
        message: text,
        history,
        userMessageId: userMessage.id,
        assistantMessageId: assistantMessage.id,
      })
    } catch (error) {
      targets.current.delete(runId)
      setRun((current) => (current?.runId === runId ? null : current))
      setThreads((previous) => {
        const list = previous[activeProject.id]
        if (!list) return previous
        return {
          ...previous,
          [activeProject.id]: list.map((message) =>
            message.id === assistantMessage.id
              ? {
                  ...message,
                  streaming: false,
                  status: 'done',
                  content: `> **Runtime error:** ${
                    error instanceof Error ? error.message : 'Unknown error'
                  }`,
                }
              : message,
          ),
        }
      })
    }
  }

  const cancelRun = () => {
    if (!run) return
    const { runId, projectId, assistantId } = run
    void window.rig.cancelChat(runId)
    targets.current.delete(runId)
    setThreads((previous) => {
      const list = previous[projectId]
      if (!list) return previous
      return {
        ...previous,
        [projectId]: list.map((message) =>
          message.id === assistantId
            ? {
                ...message,
                streaming: false,
                status: 'done',
                approvals: [],
              }
            : message,
        ),
      }
    })
    setRun(null)
  }

  const respondToApproval = async (
    approvalId: string,
    decision: 'allow' | 'deny',
    scope: 'once' | 'run',
  ) => {
    if (!run) throw new Error('There is no active run to approve.')
    await window.rig.respondToApproval(run.runId, approvalId, decision, scope)
  }

  const createProject = async (input: CreateProjectInput) => {
    const project = await window.rig.createProject(input)
    setProjects((previous) => [project, ...previous])
    setThreads((previous) => ({ ...previous, [project.id]: [] }))
    loadedThreads.current.add(project.id)
    setActiveId(project.id)
    setPage('chat')
    setDialogOpen(false)
    // A fresh project has no context files yet: continue straight into setup.
    setOnboardingId(project.id)
  }

  const applyProject = (updated: Project) => {
    setProjects((previous) =>
      previous.map((project) =>
        project.id === updated.id ? updated : project,
      ),
    )
  }

  // A different account owns different rows. Main clears its caches on
  // sign-in/out; the renderer drops local state before loading the new list.
  const clearWorkspace = () => {
    targets.current.clear()
    setThreads({})
    setSshSessions({})
    loadedThreads.current.clear()
    setRun(null)
    setProjects([])
    setActiveId(null)
    setPage('chat')
    setDialogOpen(false)
    setOnboardingId(null)
  }

  const completeSignIn = async (next: Account) => {
    setAccount(next)
    clearWorkspace()
    try {
      const list = await window.rig.listProjects()
      setProjects(list)
      setActiveId(list[0]?.id ?? null)
    } catch (error) {
      console.error('Could not load projects after sign-in', error)
    }
  }

  const handleSignOut = async () => {
    await window.rig.signOut()
    clearWorkspace()
    setAccount(null)
    setAccountOpen(false)
  }

  if (account === undefined) {
    return (
      <div className="app-drag flex h-screen w-screen items-center justify-center bg-background text-foreground">
        <p className="text-[13px] text-muted-foreground">
          Checking the session…
        </p>
      </div>
    )
  }

  if (account === null) {
    return (
      <LoginScreen config={authConfig} onSignedIn={completeSignIn} />
    )
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      <Sidebar
        projects={projects}
        activeId={activeId}
        runningProjectId={run?.projectId ?? null}
        page={page}
        appInfo={appInfo}
        account={account}
        onSelect={setActiveId}
        onNavigate={setPage}
        onCreate={() => setDialogOpen(true)}
        onSetup={() => {
          if (activeId) setOnboardingId(activeId)
        }}
        onManageAccount={() => setAccountOpen(true)}
      />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          className={
            page === 'chat'
              ? 'flex min-h-0 min-w-0 flex-1 flex-col'
              : 'hidden'
          }
        >
          <ChatPanel
            project={activeProject}
            messages={activeMessages}
            runtime={appInfo?.runtime ?? 'mock'}
            model={appInfo?.model}
            running={run !== null && run.projectId === activeProject?.id}
            busyElsewhere={run !== null && run.projectId !== activeProject?.id}
            ssh={activeSsh}
            onSshReconnect={() => void reconnectSsh()}
            onSshDisconnect={() => void closeSsh()}
            onSend={(text) => void sendMessage(text)}
            onCancel={cancelRun}
            onApproval={respondToApproval}
            onCreateProject={() => setDialogOpen(true)}
          />
        </div>
        {page === 'overview' ? (
          <OverviewPage
            project={activeProject}
            onCreateProject={() => setDialogOpen(true)}
          />
        ) : null}
        {page === 'diagrams' ? (
          <DiagramsPage
            project={activeProject}
            onCreateProject={() => setDialogOpen(true)}
          />
        ) : null}
        {page === 'actions' ? (
          <RecentActionsPage
            project={activeProject}
            onCreateProject={() => setDialogOpen(true)}
          />
        ) : null}
        {page === 'observability' ? (
          <ObservabilityPage
            project={activeProject}
            onCreateProject={() => setDialogOpen(true)}
          />
        ) : null}
        {page === 'permissions' ? (
          <PermissionsPage
            project={activeProject}
            onCreateProject={() => setDialogOpen(true)}
            onOpenSetup={() => {
              if (activeId) setOnboardingId(activeId)
            }}
          />
        ) : null}
        {page === 'settings' ? (
          <SettingsPage
            appInfo={appInfo}
            account={account}
            onManageAccount={() => setAccountOpen(true)}
          />
        ) : null}
      </main>

      <NewProjectDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onCreate={createProject}
      />

      <OnboardingDialog
        project={onboardingProject}
        open={onboardingId !== null}
        onOpenChange={(next) => {
          if (!next) setOnboardingId(null)
        }}
        onProjectUpdated={applyProject}
      />

      <AccountDialog
        account={account}
        open={accountOpen}
        onOpenChange={setAccountOpen}
        onSignOut={handleSignOut}
      />
    </div>
  )
}
