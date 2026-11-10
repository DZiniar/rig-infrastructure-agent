import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import {
  AlertTriangle,
  ArrowUp,
  Check,
  Coins,
  CornerDownLeft,
  Cpu,
  Loader2,
  MessageSquare,
  Network,
  Radar,
  Rocket,
  Sparkles,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AppInfo, Project, ToolCall } from '@rig/shared'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import {
  compactNumber,
  relativeTime,
  STATUS_LABEL,
  type UiMessage,
} from '@/lib/types'

type ChatPanelProps = {
  project: Project | null
  messages: UiMessage[]
  runtime: AppInfo['runtime']
  model?: string
  running: boolean
  busyElsewhere: boolean
  onSend: (text: string) => void
  onCancel: () => void
}

const starters = [
  {
    icon: Radar,
    title: 'Check cluster health',
    prompt: 'check cluster health',
    hint: 'Read-only status sweep',
  },
  {
    icon: Rocket,
    title: 'Plan a deploy',
    prompt: 'plan a deploy of the API service',
    hint: 'Terraform diff + rollout',
  },
  {
    icon: Coins,
    title: "Break down this week's cost",
    prompt: 'break down this week’s cost',
    hint: 'Spend by service',
  },
  {
    icon: Sparkles,
    title: 'What can you do?',
    prompt: 'what can you do?',
    hint: 'Tour of the harness',
  },
]

const environmentBadge: Record<Project['environment'], string> = {
  production: 'bg-rose-400/10 text-rose-300 border-rose-400/20',
  staging: 'bg-sky-400/10 text-sky-300 border-sky-400/20',
  development: 'bg-emerald-400/10 text-emerald-300 border-emerald-400/20',
}

function toolIcon(name: string) {
  if (name.startsWith('terraform')) return Wrench
  if (name.startsWith('aws')) return Network
  if (name.startsWith('kubectl')) return Terminal
  return Cpu
}

function ToolStrip({ tools }: { tools: ToolCall[] }) {
  return (
    <div className="mb-3 flex flex-wrap gap-1.5">
      {tools.map((tool) => {
        const Icon = toolIcon(tool.name)
        return (
          <div
            key={tool.id}
            className="flex max-w-full items-center gap-2 rounded-md border border-border/70 bg-card/60 py-1.5 pr-2.5 pl-2"
          >
            <span className="grid size-5 shrink-0 place-items-center rounded border border-border/60 bg-background/50">
              <Icon className="size-3 text-muted-foreground" />
            </span>
            <span className="font-mono text-[10.5px] text-foreground/90">
              {tool.name}
            </span>
            {tool.detail && (
              <span className="truncate font-mono text-[10px] text-muted-foreground/70">
                {tool.detail}
              </span>
            )}
            {tool.state === 'running' ? (
              <Loader2 className="size-3 animate-spin text-ring" />
            ) : tool.state === 'error' ? (
              <AlertTriangle className="size-3 text-rose-400" />
            ) : (
              <Check className="size-3 text-emerald-400" />
            )}
          </div>
        )
      })}
    </div>
  )
}

function AssistantMessage({
  message,
  runtime,
  model,
}: {
  message: UiMessage
  runtime: AppInfo['runtime']
  model?: string
}) {
  const working = message.streaming && !message.content

  return (
    <div className="flex gap-3">
      <div className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-md border border-ring/25 bg-ring/10 text-ring">
        <Terminal className="size-3.5" strokeWidth={2.2} />
      </div>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="mb-1.5 flex items-center gap-2">
          <span className="text-[12.5px] font-medium">Rig</span>
          <span className="font-mono text-[9.5px] tracking-wide text-muted-foreground/60 uppercase">
            {runtime === 'live' ? (model ?? 'live agent') : 'mock agent'}
          </span>
        </div>

        {message.tools && message.tools.length > 0 && (
          <ToolStrip tools={message.tools} />
        )}

        {working ? (
          <StatusLine status={message.status} />
        ) : (
          <div className="chat-markdown">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: (props) => (
                  <a {...props} target="_blank" rel="noreferrer" />
                ),
              }}
            >
              {message.content}
            </ReactMarkdown>
            {message.streaming && <span className="stream-cursor" />}
          </div>
        )}

        {!message.streaming && message.usage && (
          <div className="mt-2.5 flex items-center gap-3 font-mono text-[9.5px] text-muted-foreground/55">
            <span>{compactNumber(message.usage.inputTokens)} in</span>
            <span>{compactNumber(message.usage.outputTokens)} out</span>
            <span className="text-muted-foreground/40">·</span>
            <span>{relativeTime(message.createdAt)}</span>
          </div>
        )}
      </div>
    </div>
  )
}

function StatusLine({ status }: { status?: UiMessage['status'] }) {
  const label = status ? STATUS_LABEL[status] : 'Thinking'
  return (
    <div className="flex h-7 items-center gap-2.5 text-[12.5px] text-muted-foreground">
      <span className="flex items-end gap-1">
        {[0, 1, 2].map((index) => (
          <span
            key={index}
            className="status-dot size-1 rounded-full bg-ring"
            style={{ animationDelay: `${index * 0.14}s` }}
          />
        ))}
      </span>
      {label}…
    </div>
  )
}

function UserMessage({ message }: { message: UiMessage }) {
  return (
    <div className="flex justify-end pl-10">
      <div className="max-w-[85%] rounded-lg rounded-br-sm border border-border/60 bg-secondary/70 px-3.5 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap">
        {message.content}
      </div>
    </div>
  )
}

function EmptyState({
  project,
  onPick,
  runtime,
  model,
}: {
  project: Project
  onPick: (prompt: string) => void
  runtime: AppInfo['runtime']
  model?: string
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 pb-10">
      <div className="grid size-11 place-items-center rounded-lg border border-ring/25 bg-gradient-to-b from-ring/15 to-transparent text-ring">
        <Network className="size-5" />
      </div>
      <h2 className="mt-4 text-[17px] font-semibold tracking-tight">
        Talk to {project.name}
      </h2>
      <p className="mt-1.5 max-w-md text-center text-[12.5px] leading-relaxed text-muted-foreground">
        {project.description}
      </p>

      <div className="mt-6 grid w-full max-w-lg grid-cols-2 gap-2">
        {starters.map((starter) => (
          <button
            key={starter.title}
            onClick={() => onPick(starter.prompt)}
            className="group flex items-start gap-2.5 rounded-md border border-border/60 bg-card/30 px-3 py-2.5 text-left transition-colors hover:border-border hover:bg-card/70"
          >
            <starter.icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-ring" />
            <span className="min-w-0">
              <span className="block text-[12px] font-medium">
                {starter.title}
              </span>
              <span className="mt-0.5 block text-[10.5px] text-muted-foreground/70">
                {starter.hint}
              </span>
            </span>
          </button>
        ))}
      </div>

      <div className="mt-5 flex items-center gap-1.5 text-[10.5px] text-muted-foreground/60">
        <Sparkles className="size-3" />
        {runtime === 'live'
          ? `Live ${model ?? 'model'} via OpenCode Go — tools stay read-only`
          : 'Running on the local mock — nothing will be changed'}
      </div>
    </div>
  )
}

export function ChatPanel({
  project,
  messages,
  runtime,
  model,
  running,
  busyElsewhere,
  onSend,
  onCancel,
}: ChatPanelProps) {
  const [draft, setDraft] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setDraft('')
  }, [project?.id])

  useEffect(() => {
    const node = scrollRef.current
    if (!node) return
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' })
  }, [messages, running])

  useEffect(() => {
    const node = textareaRef.current
    if (!node) return
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`
  }, [draft])

  if (!project) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        Select or create a project to start.
      </div>
    )
  }

  const submit = () => {
    const text = draft.trim()
    if (!text || running || busyElsewhere) return
    onSend(text)
    setDraft('')
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submit()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  }

  const pickStarter = (prompt: string) => {
    if (running || busyElsewhere) return
    onSend(prompt)
  }

  const turns = messages.filter((message) => message.role === 'user').length

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="app-drag flex h-14 shrink-0 items-center gap-3 border-b border-border/60 px-5">
        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-[13.5px] font-semibold tracking-tight">
            {project.name}
          </h1>
          <span
            className={cn(
              'rounded-sm border px-1.5 py-0 font-mono text-[9.5px] tracking-wide uppercase',
              environmentBadge[project.environment],
            )}
          >
            {project.environment}
          </span>
        </div>
        <span className="hidden items-center gap-1.5 text-[11px] text-muted-foreground/70 md:flex">
          <span className="text-border">/</span>
          {project.provider}
          <span className="text-border">·</span>
          <span className="font-mono">{project.region}</span>
        </span>

        <div className="app-no-drag ml-auto flex items-center gap-2">
          <Badge variant="outline" className="hidden lg:inline-flex">
            <MessageSquare className="size-3" />
            {turns} {turns === 1 ? 'turn' : 'turns'}
          </Badge>
          <Badge variant="accent">
            <span className="size-1.5 rounded-full bg-ring" />
            {runtime === 'live' ? 'Live runtime' : 'Mock runtime'}
          </Badge>
        </div>
      </header>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
      >
        {messages.length === 0 ? (
          <EmptyState
            project={project}
            onPick={pickStarter}
            runtime={runtime}
            model={model}
          />
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-6 py-7">
            {messages.map((message) =>
              message.role === 'user' ? (
                <UserMessage key={message.id} message={message} />
              ) : (
                <AssistantMessage
                  key={message.id}
                  message={message}
                  runtime={runtime}
                  model={model}
                />
              ),
            )}
          </div>
        )}
      </div>

      <div className="shrink-0 bg-gradient-to-t from-background via-background to-background/0 px-6 pt-2 pb-4">
        <form onSubmit={handleSubmit} className="mx-auto w-full max-w-3xl">
          <div className="rounded-lg border border-border/80 bg-card/70 shadow-lg shadow-black/20 transition-colors focus-within:border-ring/40">
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
              rows={1}
              disabled={busyElsewhere}
              placeholder={
                busyElsewhere
                  ? 'A run is active in another project…'
                  : `Ask about ${project.name}…`
              }
              className="max-h-40 min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[13.5px] leading-relaxed outline-none placeholder:text-muted-foreground/60 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <div className="flex items-center gap-2 px-2.5 pt-1 pb-2.5">
              <div className="flex items-center gap-1.5 pl-1.5 text-[10.5px] text-muted-foreground/60">
                <Sparkles className="size-3" />
                <span className="hidden sm:inline">
                  {busyElsewhere
                    ? 'Waiting for the active run to finish'
                    : runtime === 'live'
                      ? `Live run · ${model ?? 'OpenCode Go'}`
                      : 'Mock run · tools stay read-only'}
                </span>
              </div>

              <div className="ml-auto flex items-center gap-2">
                <span className="hidden items-center gap-1 font-mono text-[9.5px] text-muted-foreground/50 md:flex">
                  <CornerDownLeft className="size-2.5" />
                  send
                </span>
                {busyElsewhere ? (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="secondary"
                    disabled
                    aria-label="Another project is running"
                  >
                    <Loader2 className="size-3.5 animate-spin" />
                  </Button>
                ) : running ? (
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="secondary"
                    onClick={onCancel}
                    aria-label="Stop the run"
                  >
                    <Square className="size-3 fill-current" />
                  </Button>
                ) : (
                  <Button
                    type="submit"
                    size="icon-sm"
                    disabled={!draft.trim()}
                    aria-label="Send message"
                  >
                    <ArrowUp className="size-4" />
                  </Button>
                )}
              </div>
            </div>
          </div>
          <p className="mt-2 text-center text-[10px] text-muted-foreground/40">
            Rig is a demo. The live agent will ask for approval before changing
            infrastructure.
          </p>
        </form>
      </div>
    </div>
  )
}
