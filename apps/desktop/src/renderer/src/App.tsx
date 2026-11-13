import { useEffect, useRef, useState } from 'react'
import type {
  Account,
  AppInfo,
  ChatEvent,
  CreateProjectInput,
  Project,
  ThreadDetail,
} from '@rig/shared'
import { AccountDialog } from '@/components/AccountDialog'
import { ChatPanel } from '@/components/chat/ChatPanel'
import { NewProjectDialog } from '@/components/NewProjectDialog'
import { Sidebar } from '@/components/Sidebar'
import {
  type ActiveRun,
  type UiMessage,
} from '@/lib/types'

export default function App() {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [account, setAccount] = useState<Account | null>(null)
  const [accountOpen, setAccountOpen] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [threads, setThreads] = useState<Record<string, UiMessage[]>>({})
  const [run, setRun] = useState<ActiveRun | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const targets = useRef(
    new Map<string, { projectId: string; assistantId: string }>(),
  )
  const loadedThreads = useRef(new Set<string>())

  useEffect(() => {
    void Promise.all([
      window.rig.getAppInfo(),
      window.rig.listProjects(),
      // A broken or offline API must not hide the projects fallback; the
      // account panel simply stays in its loading state.
      window.rig.getAccount().catch(() => null),
    ])
      .then(([info, list, session]) => {
        setAppInfo(info)
        setProjects(list)
        setAccount(session)
        setActiveId((current) => current ?? list[0]?.id ?? null)
      })
      .catch((error: unknown) => {
        console.error('Could not load the Rig workspace', error)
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
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        setDialogOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const activeProject =
    projects.find((project) => project.id === activeId) ?? null
  const activeMessages = activeId ? (threads[activeId] ?? []) : []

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
            ? { ...message, streaming: false, status: 'done' }
            : message,
        ),
      }
    })
    setRun(null)
  }

  const createProject = async (input: CreateProjectInput) => {
    const project = await window.rig.createProject(input)
    setProjects((previous) => [project, ...previous])
    setThreads((previous) => ({ ...previous, [project.id]: [] }))
    loadedThreads.current.add(project.id)
    setActiveId(project.id)
    setDialogOpen(false)
  }

  // Signing in or out changes the owner of every project and thread. Main
  // aborts in-flight runs and clears its caches; the renderer starts with a
  // clean workspace and reloads the list for the new identity.
  const applyAccount = async (next: Account) => {
    setAccount(next)
    targets.current.clear()
    setThreads({})
    loadedThreads.current.clear()
    setRun(null)
    setProjects([])
    setActiveId(null)
    try {
      const list = await window.rig.listProjects()
      setProjects(list)
      setActiveId(list[0]?.id ?? null)
    } catch (error) {
      console.error('Could not reload projects after the account change', error)
    }
  }

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
      <Sidebar
        projects={projects}
        activeId={activeId}
        runningProjectId={run?.projectId ?? null}
        appInfo={appInfo}
        account={account}
        onSelect={setActiveId}
        onCreate={() => setDialogOpen(true)}
        onManageAccount={() => setAccountOpen(true)}
      />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ChatPanel
          project={activeProject}
          messages={activeMessages}
          runtime={appInfo?.runtime ?? 'mock'}
          model={appInfo?.model}
          running={run !== null && run.projectId === activeProject?.id}
          busyElsewhere={run !== null && run.projectId !== activeProject?.id}
          onSend={(text) => void sendMessage(text)}
          onCancel={cancelRun}
        />
      </main>

      <NewProjectDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onCreate={createProject}
      />

      <AccountDialog
        account={account}
        open={accountOpen}
        onOpenChange={setAccountOpen}
        onAccountChange={applyAccount}
      />
    </div>
  )
}
