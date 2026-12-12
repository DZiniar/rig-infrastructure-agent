import { useEffect, useRef, useState } from 'react'
import { appendTranscriptEvent } from '@rig/shared'
import type {
  Account,
  AppInfo,
  AuthConfig,
  ChatEvent,
  CreateProjectInput,
  Project,
  SshSession,
  Thread,
  ThreadDetail,
} from '@rig/shared'
import { AccountDialog } from '@/components/AccountDialog'
import { ChatPanel } from '@/components/chat/ChatPanel'
import { DeleteProjectDialog } from '@/components/DeleteProjectDialog'
import { LoginScreen } from '@/components/LoginScreen'
import { NewProjectDialog } from '@/components/NewProjectDialog'
import { OnboardingDialog } from '@/components/OnboardingDialog'
import { DiagramsPage } from '@/components/pages/DiagramsPage'
import {
  ObservabilityPage,
  type ObservabilityFocus,
} from '@/components/pages/ObservabilityPage'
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
import { conversationHistory } from '@/lib/context'
import { getModelPreference, pickModel, setModelPreference } from '@/lib/model'

/** Prompts stored with a `/compact` exchange; the transcript hides the text. */
const COMPACT_INSTRUCTION = 'Summarize the conversation so far.'

function toUiMessages(detail: ThreadDetail): UiMessage[] {
  return detail.messages.map((message) => ({
    id: message.id,
    role: message.role,
    content: message.content,
    createdAt: message.createdAt,
    tools: message.tools,
    blocks: message.blocks,
    status: message.status,
    usage: message.usage,
    compact: message.compact,
    streaming: false,
  }))
}

export default function App() {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  /** Chat model chosen on this device; `null` until the agent reports its list. */
  const [model, setModel] = useState<string | null>(null)
  // `undefined` means "checking the stored session"; `null` means signed out.
  const [account, setAccount] = useState<Account | null | undefined>(undefined)
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [page, setPage] = useState<WorkspacePage>('chat')
  // A service opened from a diagram node; the Observability page filters to it.
  const [observabilityFocus, setObservabilityFocus] =
    useState<ObservabilityFocus | null>(null)
  const [threads, setThreads] = useState<Record<string, UiMessage[]>>({})
  /** Conversations per project, newest activity first. */
  const [conversations, setConversations] = useState<Record<string, Thread[]>>(
    {},
  )
  /** The conversation currently open in each project. */
  const [activeThreads, setActiveThreads] = useState<
    Record<string, string | null>
  >({})
  const [sshSessions, setSshSessions] = useState<Record<string, SshSession>>({})
  const [run, setRun] = useState<ActiveRun | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [onboardingId, setOnboardingId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Project | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const targets = useRef(
    new Map<string, { projectId: string; assistantId: string }>(),
  )
  const loadedProjects = useRef(new Set<string>())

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

  // Keep the pick valid as the agent health probe changes: the stored model
  // wins only while the deployment still allows it.
  useEffect(() => {
    const stored = getModelPreference()
    setModel((current) => {
      const allowed =
        !appInfo?.models?.length ||
        (current !== null && appInfo.models.includes(current))
      return allowed && current ? current : pickModel(stored, appInfo)
    })
  }, [appInfo])

  // Open the newest conversation the first time a project is selected. The
  // list and the messages live in the API, so switching projects and back is
  // instant and never re-fetches what is already in memory.
  const loadConversations = async (projectId: string) => {
    try {
      let list = await window.rig.listThreads(projectId)
      if (list.length === 0) {
        list = [await window.rig.createThread(projectId)]
      }
      setConversations((previous) => ({ ...previous, [projectId]: list }))
      const thread = list[0]
      if (!thread) throw new Error('The project has no conversation.')
      setActiveThreads((previous) => ({ ...previous, [projectId]: thread.id }))
      const detail = await window.rig.getThreadById(thread.id)
      setThreads((previous) => ({
        ...previous,
        [projectId]: toUiMessages(detail),
      }))
    } catch (error) {
      loadedProjects.current.delete(projectId)
      console.error('Could not load the conversations', error)
    }
  }

  useEffect(() => {
    if (!activeId || loadedProjects.current.has(activeId)) return
    loadedProjects.current.add(activeId)
    void loadConversations(activeId)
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
              return {
                ...message,
                tools: next,
                blocks: appendTranscriptEvent(message.blocks ?? [], event),
              }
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
              blocks: appendTranscriptEvent(message.blocks ?? [], event),
            }))
            break
          case 'chart':
            patch((message) => ({
              ...message,
              charts: [...(message.charts ?? []), event.chart],
              blocks: appendTranscriptEvent(message.blocks ?? [], event),
            }))
            break
          case 'stats':
            patch((message) => ({
              ...message,
              blocks: appendTranscriptEvent(message.blocks ?? [], event),
            }))
            break
          case 'diagram':
            patch((message) => ({
              ...message,
              blocks: appendTranscriptEvent(message.blocks ?? [], event),
            }))
            break
          case 'text':
            patch((message) => ({
              ...message,
              content: message.content + event.delta,
              blocks: appendTranscriptEvent(message.blocks ?? [], event),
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
              blocks: appendTranscriptEvent(message.blocks ?? [], event),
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
  const activeConversations = activeId ? (conversations[activeId] ?? []) : []
  const activeThreadId = activeId ? (activeThreads[activeId] ?? null) : null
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

  const sendMessage = async (text: string) => sendTurn(text, false)

  const selectModel = (next: string) => {
    setModel(next)
    setModelPreference(next)
  }

  /**
   * Sends one turn. `/compact` reuses the run stream, so the agent's briefing
   * arrives like any other reply; only the request flag and the stored marker
   * differ. The next prompt starts at that exchange.
   */
  const sendTurn = async (text: string, compact: boolean) => {
    if (!activeProject || run) return
    const threadId = activeThreads[activeProject.id] ?? undefined

    const history = conversationHistory(threads[activeProject.id] ?? [])

    const runId = crypto.randomUUID()
    const userMessage: UiMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
      createdAt: Date.now(),
      compact: compact || undefined,
    }
    const assistantMessage: UiMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      tools: [],
      blocks: [],
      approvals: [],
      status: 'planning',
      compact: compact || undefined,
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
    if (threadId) {
      const title = text.trim().replace(/\s+/g, ' ').slice(0, 60)
      setConversations((previous) => {
        const list = previous[activeProject.id]
        if (!list) return previous
        return {
          ...previous,
          [activeProject.id]: list
            .map((thread) =>
              thread.id === threadId
                ? {
                    ...thread,
                    title:
                      !compact && thread.title === 'New conversation'
                        ? title || thread.title
                        : thread.title,
                    updatedAt: Date.now(),
                  }
                : thread,
            )
            .sort((a, b) => b.updatedAt - a.updatedAt),
        }
      })
    }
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
        threadId,
        message: text,
        model: model ?? appInfo?.model,
        history,
        compact,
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
                  blocks: appendTranscriptEvent(message.blocks ?? [], {
                    type: 'error',
                    message:
                      error instanceof Error ? error.message : 'Unknown error',
                  }),
                }
              : message,
          ),
        }
      })
    }
  }

  const compactConversation = () => {
    void sendTurn(COMPACT_INSTRUCTION, true)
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
    scope: 'once' | 'run' | 'forever',
  ) => {
    if (!run) throw new Error('There is no active run to approve.')
    await window.rig.respondToApproval(run.runId, approvalId, decision, scope)
  }

  const createProject = async (input: CreateProjectInput) => {
    const project = await window.rig.createProject(input)
    setProjects((previous) => [project, ...previous])
    setThreads((previous) => ({ ...previous, [project.id]: [] }))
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

  const openThread = async (projectId: string, threadId: string) => {
    if (run) return
    try {
      const detail = await window.rig.getThreadById(threadId)
      setActiveThreads((previous) => ({ ...previous, [projectId]: threadId }))
      setThreads((previous) => ({
        ...previous,
        [projectId]: toUiMessages(detail),
      }))
    } catch (error) {
      console.error('Could not open the conversation', error)
    }
  }

  const startThread = async (projectId: string) => {
    if (run) return
    try {
      const thread = await window.rig.createThread(projectId)
      setConversations((previous) => ({
        ...previous,
        [projectId]: [thread, ...(previous[projectId] ?? [])],
      }))
      setActiveThreads((previous) => ({ ...previous, [projectId]: thread.id }))
      setThreads((previous) => ({ ...previous, [projectId]: [] }))
    } catch (error) {
      console.error('Could not start a conversation', error)
    }
  }

  const deleteProject = async (project: Project) => {
    setDeleting(true)
    setDeleteError(null)
    try {
      await window.rig.deleteProject(project.id)
      const remaining = projects.filter((item) => item.id !== project.id)
      setProjects(remaining)
      setThreads((previous) => {
        const next = { ...previous }
        delete next[project.id]
        return next
      })
      setConversations((previous) => {
        const next = { ...previous }
        delete next[project.id]
        return next
      })
      setActiveThreads((previous) => {
        const next = { ...previous }
        delete next[project.id]
        return next
      })
      setSshSessions((previous) => {
        const next = { ...previous }
        delete next[project.id]
        return next
      })
      loadedProjects.current.delete(project.id)
      if (run?.projectId === project.id) setRun(null)
      setActiveId((current) =>
        current === project.id ? (remaining[0]?.id ?? null) : current,
      )
      setDeleteTarget(null)
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : 'Could not delete the project.',
      )
    } finally {
      setDeleting(false)
    }
  }

  // A different account owns different rows. Main clears its caches on
  // sign-in/out; the renderer drops local state before loading the new list.
  const clearWorkspace = () => {
    targets.current.clear()
    setThreads({})
    setConversations({})
    setActiveThreads({})
    setSshSessions({})
    loadedProjects.current.clear()
    setRun(null)
    setProjects([])
    setActiveId(null)
    setPage('chat')
    setDialogOpen(false)
    setOnboardingId(null)
    setDeleteTarget(null)
    setDeleteError(null)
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
        onSelect={(projectId) => {
          setActiveId(projectId)
          setObservabilityFocus(null)
        }}
        onNavigate={(next) => {
          setPage(next)
          // Only a diagram node sets a focus; leaving it clears the filter.
          setObservabilityFocus(null)
        }}
        onCreate={() => setDialogOpen(true)}
        onDelete={(project) => {
          setDeleteError(null)
          setDeleteTarget(project)
        }}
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
            model={model ?? appInfo?.model}
            models={appInfo?.models}
            onSelectModel={selectModel}
            contextWindow={appInfo?.contextWindow}
            running={run !== null && run.projectId === activeProject?.id}
            busyElsewhere={run !== null && run.projectId !== activeProject?.id}
            ssh={activeSsh}
            conversations={activeConversations}
            activeThreadId={activeThreadId}
            onSelectThread={(threadId) => {
              if (activeId) void openThread(activeId, threadId)
            }}
            onNewThread={() => {
              if (activeId) void startThread(activeId)
            }}
            onSshReconnect={() => void reconnectSsh()}
            onSshDisconnect={() => void closeSsh()}
            onSend={(text) => void sendMessage(text)}
            onCompact={compactConversation}
            onCancel={cancelRun}
            onNavigate={setPage}
            onOpenService={(service) => {
              setObservabilityFocus({ service, nonce: Date.now() })
              setPage('observability')
            }}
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
            onOpenService={(service) => {
              setObservabilityFocus({ service, nonce: Date.now() })
              setPage('observability')
            }}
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
            focus={observabilityFocus}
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

      <DeleteProjectDialog
        project={deleteTarget}
        open={deleteTarget !== null}
        busy={deleting}
        error={deleteError}
        onOpenChange={(next) => {
          if (next) return
          setDeleteTarget(null)
          setDeleteError(null)
        }}
        onConfirm={() => {
          if (deleteTarget) void deleteProject(deleteTarget)
        }}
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
