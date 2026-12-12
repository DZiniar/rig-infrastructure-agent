import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type UIEvent,
} from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Coins,
  CornerDownLeft,
  Cpu,
  FileText,
  History,
  Loader2,
  MessageSquare,
  Minimize2,
  Network,
  Plus,
  Radar,
  Rocket,
  Sparkles,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type {
  AppInfo,
  ApprovalDecision,
  ApprovalScope,
  Project,
  RunArtifact,
  SshSession,
  Thread,
  ToolCall,
} from '@rig/shared'
import { ApprovalCard } from '@/components/chat/ApprovalCard'
import { ContextMeter } from '@/components/chat/ContextMeter'
import { ChartCard } from '@/components/charts/ChartCard'
import { DiagramCard } from '@/components/diagrams/DiagramCard'
import { ObservabilityCard } from '@/components/observability/ObservabilityCard'
import { StatsCard } from '@/components/charts/StatsCard'
import { ProjectEmptyState } from '@/components/ProjectEmptyState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { contextTokens } from '@/lib/context'
import {
  chatCommandsHelp,
  matchingChatCommands,
  resolveChatCommand,
  type ChatCommand,
} from '@/lib/chat-commands'
import { setThemePreferenceFrom, useTheme } from '@/lib/theme'
import {
  compactNumber,
  relativeTime,
  STATUS_LABEL,
  type UiMessage,
  type WorkspacePage,
} from '@/lib/types'

type ChatPanelProps = {
  project: Project | null
  messages: UiMessage[]
  runtime: AppInfo['runtime']
  model?: string
  /** Models the agent allows; more than one turns on the header picker. */
  models?: string[]
  onSelectModel?: (model: string) => void
  /** Model context limit in tokens, reported by the agent health probe. */
  contextWindow?: number
  running: boolean
  busyElsewhere: boolean
  ssh?: SshSession | null
  conversations: Thread[]
  activeThreadId: string | null
  onSelectThread: (threadId: string) => void
  onNewThread: () => void
  onSshReconnect?: () => void
  onSshDisconnect?: () => void
  onSend: (text: string) => void
  onCompact: () => void
  onCancel: () => void
  onNavigate: (page: WorkspacePage) => void
  /** Open a diagram node's service in the project observability page. */
  onOpenService?: (service: string) => void
  onApproval: (
    approvalId: string,
    decision: ApprovalDecision,
    scope: ApprovalScope,
  ) => Promise<void>
  onCreateProject?: () => void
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
  production: 'border-destructive/25 bg-destructive/10 text-destructive',
  staging: 'border-warn/25 bg-warn/10 text-warn',
  development: 'border-ring/25 bg-ring/10 text-ring',
}

/** Distance from the bottom, in pixels, that still counts as "following". */
const STICK_DISTANCE = 80

/** A deliberate scroll up this far reveals the "jump to latest" control. */
const JUMP_DISTANCE = 200

function toolIcon(name: string) {
  if (name.startsWith('terraform')) return Wrench
  if (name.startsWith('aws')) return Network
  if (name.startsWith('kubectl')) return Terminal
  return Cpu
}

const toolStateLabel: Record<ToolCall['state'], string> = {
  running: 'running',
  waiting: 'waiting',
  done: 'done',
  error: 'failed',
}

/** Text of the newest assistant reply, used by the `/copy` command. */
function lastAssistantText(messages: readonly UiMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role !== 'assistant') continue
    if (message.compact) continue
    const text = message.content.trim()
    if (text) return text
  }

  return ''
}

/**
 * Command palette shown above the composer while the draft starts with a
 * slash. Tab cycles the highlight, Enter runs the active command.
 */
function CommandMenu({
  commands,
  activeName,
  onSelect,
  onHover,
}: {
  commands: readonly ChatCommand[]
  activeName: string | null
  onSelect: (command: ChatCommand) => void
  onHover: (command: ChatCommand) => void
}) {
  return (
    <div
      role="group"
      aria-label="Chat commands"
      className="absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-lg border border-border bg-card shadow-lg shadow-(--shadow-soft)"
    >
      {commands.map((command, index) => (
        <button
          key={command.name}
          type="button"
          aria-current={command.name === activeName ? 'true' : undefined}
          // Keep the caret in the composer while picking with the mouse.
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onHover(command)}
          onClick={() => onSelect(command)}
          className={cn(
            'flex w-full items-baseline gap-3 px-4 py-2 text-left transition-colors',
            index === 0 ? '' : 'border-t border-border/60',
            command.name === activeName ? 'bg-secondary' : 'hover:bg-secondary/60',
          )}
        >
          <span className="min-w-16 font-mono text-[12px] font-semibold text-ring">
            /{command.name}
          </span>
          <span className="text-[12px] leading-[1.4] text-muted-foreground">
            {command.description}
          </span>
        </button>
      ))}
    </div>
  )
}

/**
 * Legacy layout for messages persisted before transcript blocks existed: a
 * tool strip, collapsed outputs, then the answer text.
 */
function ToolStrip({ tools }: { tools: ToolCall[] }) {
  return (
    <div className="mb-4 flex flex-wrap gap-1.5">
      {tools.map((tool) => {
        const Icon = toolIcon(tool.name)
        return (
          <div
            key={tool.id}
            className="flex max-w-full items-center gap-2 rounded-md border border-border/70 bg-card/60 py-1 pr-2.5 pl-1.5"
          >
            <span className="grid size-5 shrink-0 place-items-center rounded border border-border/60 bg-background/50">
              <Icon className="size-3 text-muted-foreground" />
            </span>
            <span className="font-mono text-[12px] text-foreground/90">
              {tool.name}
            </span>
            {tool.detail && (
              <span className="truncate font-mono text-[11px] text-muted-foreground">
                {tool.detail}
              </span>
            )}
            {tool.state === 'running' ? (
              <Loader2 className="size-3 shrink-0 animate-spin text-ring" />
            ) : tool.state === 'waiting' ? (
              <span className="flex shrink-0 items-center gap-1 text-[10px] text-warn">
                <Loader2 className="size-3 animate-spin" />
                waiting
              </span>
            ) : tool.state === 'error' ? (
              <AlertTriangle className="size-3 shrink-0 text-destructive" />
            ) : (
              <Check className="size-3 shrink-0 text-ring" />
            )}
          </div>
        )
      })}
    </div>
  )
}

function ToolOutput({ tools }: { tools: ToolCall[] }) {
  const outputs = tools.filter((tool) => tool.output)
  if (outputs.length === 0) return null

  return (
    <div className="mb-4 space-y-1.5">
      {outputs.map((tool) => (
        <details
          key={`${tool.id}-output`}
          className="rounded-md border border-border/60 bg-secondary/30"
        >
          <summary className="cursor-pointer px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground select-none">
            {tool.name} output
          </summary>
          <pre className="max-h-64 overflow-auto border-t border-border/50 px-2.5 py-2 font-mono text-[11px] leading-4 whitespace-pre-wrap text-foreground/90">
            {tool.output}
          </pre>
        </details>
      ))}
    </div>
  )
}

function ToolCallCard({ tool }: { tool: ToolCall }) {
  const Icon = toolIcon(tool.name)
  const active = tool.state === 'running' || tool.state === 'waiting'

  return (
    <details className="group overflow-hidden rounded-lg border border-border/70 bg-card/40 transition-colors open:border-border open:bg-card/70">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 px-2.5 py-2 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-details-marker]:hidden">
        <span className="grid size-6 shrink-0 place-items-center rounded border border-border/60 bg-background/50">
          <Icon className="size-3 text-muted-foreground" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-mono text-[12px] text-foreground/90">
            {tool.name}
          </span>
          {tool.detail ? (
            <span className="block truncate font-mono text-[11px] text-muted-foreground">
              {tool.detail}
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[10px] tracking-wide text-muted-2 uppercase">
          {active ? (
            <Loader2 className="size-3 animate-spin text-ring" />
          ) : tool.state === 'error' ? (
            <AlertTriangle className="size-3 text-destructive" />
          ) : (
            <Check className="size-3 text-ring" />
          )}
          {toolStateLabel[tool.state]}
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-2 transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t border-border/50 bg-secondary/20">
        {tool.output ? (
          <pre className="max-h-64 overflow-auto px-3 py-2 font-mono text-[11px] leading-4 whitespace-pre-wrap text-foreground/90">
            {tool.output}
          </pre>
        ) : (
          <p className="px-3 py-2 text-[11px] leading-4 text-muted-foreground">
            {tool.state === 'error'
              ? 'No output — the tool failed.'
              : tool.state === 'waiting'
                ? 'Paused until you decide on the approval.'
                : tool.state === 'running'
                  ? 'No output yet.'
                  : 'This tool returned no output.'}
          </p>
        )}
      </div>
    </details>
  )
}

function ArtifactStrip({ artifacts }: { artifacts?: RunArtifact[] }) {
  if (!artifacts || artifacts.length === 0) return null

  return (
    <div className="space-y-1.5">
      {artifacts.map((artifact) => (
        <details
          key={artifact.id}
          className="rounded-md border border-border/60 bg-secondary/30"
        >
          <summary className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-[11px] text-muted-foreground select-none">
            <FileText className="size-3 shrink-0" />
            <span className="truncate">{artifact.title}</span>
            <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-2">
              {artifact.truncated ? 'truncated' : 'run log'}
            </span>
          </summary>
          <pre className="max-h-72 overflow-auto border-t border-border/50 px-2.5 py-2 font-mono text-[11px] leading-4 whitespace-pre-wrap text-foreground/90">
            {artifact.content}
          </pre>
        </details>
      ))}
    </div>
  )
}

function MarkdownText({
  text,
  streaming,
}: {
  text: string
  streaming?: boolean
}) {
  return (
    <div className="chat-markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
        }}
      >
        {text}
      </ReactMarkdown>
      {streaming && <span className="stream-cursor" />}
    </div>
  )
}

function AssistantMessage({
  message,
  runtime,
  model,
  onOpenService,
  onApproval,
}: {
  message: UiMessage
  runtime: AppInfo['runtime']
  model?: string
  onOpenService?: (service: string) => void
  onApproval: (
    approvalId: string,
    decision: ApprovalDecision,
    scope: ApprovalScope,
  ) => Promise<void>
}) {
  const working = message.streaming && !message.content
  const approvals = message.approvals ?? []
  const waiting = approvals.some((entry) => !entry.result)
  const blocks = message.blocks ?? []
  const toolsById = new Map(
    (message.tools ?? []).map((tool) => [tool.id, tool]),
  )
  // Approvals always render after the whole answer, at the bottom of the
  // message, so a permission request never hides between tool cards.
  const blockNodes = blocks.map((block, index) => {
    if (block.kind === 'text') {
      return (
        <MarkdownText
          key={`text-${index}`}
          text={block.text}
          streaming={Boolean(message.streaming) && index === blocks.length - 1}
        />
      )
    }
    if (block.kind === 'tool') {
      const tool = toolsById.get(block.toolId)
      if (!tool) return null
      return (
        <div key={`tool-${block.toolId}`} className="space-y-2">
          <ToolCallCard tool={tool} />
        </div>
      )
    }
    if (block.kind === 'artifact') {
      return (
        <ArtifactStrip
          key={`artifact-${block.artifact.id}`}
          artifacts={[block.artifact]}
        />
      )
    }
    if (block.kind === 'chart') {
      return <ChartCard key={`chart-${index}`} chart={block.chart} />
    }
    if (block.kind === 'stats') {
      return <StatsCard key={`stats-${index}`} stats={block.stats} />
    }
    if (block.kind === 'observability') {
      return (
        <ObservabilityCard
          key={`observability-${index}`}
          observability={block.observability}
        />
      )
    }
    return (
      <DiagramCard
        key={`diagram-${index}`}
        diagram={block.diagram}
        onOpenService={onOpenService}
      />
    )
  })

  return (
    <div className="flex gap-3">
      <div className="grid size-7 shrink-0 place-items-center rounded-md border border-ring/25 bg-ring/10 text-ring">
        <Terminal className="size-3.5" strokeWidth={2.2} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="mb-2 flex items-center gap-2">
          <span className="text-[13px] leading-5 font-medium">Rig</span>
          <span className="font-mono text-[11px] tracking-wide text-muted-foreground uppercase">
            {runtime === 'live' ? (model ?? 'live agent') : 'mock agent'}
          </span>
        </div>

        {blocks.length > 0 ? (
          <div className="space-y-3">{blockNodes}</div>
        ) : (
          <>
            {message.tools && message.tools.length > 0 && (
              <ToolStrip tools={message.tools} />
            )}
            {message.tools && message.tools.length > 0 && (
              <ToolOutput tools={message.tools} />
            )}
            <div className="mb-4">
              <ArtifactStrip artifacts={message.artifacts} />
            </div>
            {message.charts && message.charts.length > 0 ? (
              <div className="mb-4 space-y-2.5">
                {message.charts.map((chart, index) => (
                  <ChartCard key={`${chart.title}-${index}`} chart={chart} />
                ))}
              </div>
            ) : null}
            {message.content ? (
              <MarkdownText
                text={message.content}
                streaming={message.streaming}
              />
            ) : null}
          </>
        )}

        {approvals.map((entry) => (
          <ApprovalCard
            key={entry.request.id}
            entry={entry}
            onDecision={onApproval}
          />
        ))}

        {waiting ? <StatusLine label="Waiting for your approval" /> : null}
        {working && !waiting ? (
          <StatusLine status={message.status} />
        ) : null}

        {!message.streaming && message.usage && (
          <div className="mt-3 flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
            <span>{compactNumber(message.usage.inputTokens)} in</span>
            <span>{compactNumber(message.usage.outputTokens)} out</span>
            <span aria-hidden="true">·</span>
            <span>{relativeTime(message.createdAt)}</span>
          </div>
        )}
      </div>
    </div>
  )
}

function StatusLine({
  status,
  label,
}: {
  status?: UiMessage['status']
  label?: string
}) {
  const text = label ?? (status ? STATUS_LABEL[status] : 'Thinking')
  return (
    <div className="flex h-5 items-center gap-2.5 text-[13px] text-muted-foreground">
      <span className="flex items-end gap-1">
        {[0, 1, 2].map((index) => (
          <span
            key={index}
            className="status-dot size-1 rounded-full bg-ring"
            style={{ animationDelay: `${index * 0.14}s` }}
          />
        ))}
      </span>
      {text}…
    </div>
  )
}

/**
 * The `/compact` exchange. Its instruction stays hidden; the briefing marks the
 * point after which the older transcript is no longer sent to the agent.
 */
function CompactedMessage({ message }: { message: UiMessage }) {
  return (
    <div className="flex gap-3">
      <div className="grid size-7 shrink-0 place-items-center rounded-md border border-border bg-card text-muted-foreground">
        <Minimize2 className="size-3.5" strokeWidth={2.2} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="mb-2 flex items-center gap-2">
          <span className="text-[13px] leading-5 font-medium">
            Conversation compacted
          </span>
          <span className="font-mono text-[11px] tracking-wide text-muted-foreground uppercase">
            summary
          </span>
        </div>
        {message.content ? (
          <MarkdownText
            text={message.content}
            streaming={Boolean(message.streaming)}
          />
        ) : message.streaming ? (
          <StatusLine label="Compressing the conversation" />
        ) : (
          <p className="text-[13px] text-muted-foreground">
            The conversation could not be compacted.
          </p>
        )}
      </div>
    </div>
  )
}

function UserMessage({ message }: { message: UiMessage }) {  return (
    <div className="flex justify-end pl-10">
      <div className="max-w-[85%] rounded-xl rounded-br-md border border-border/60 bg-secondary/70 px-4 py-2.5 text-[14px] leading-relaxed whitespace-pre-wrap">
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
    <div className="flex h-full flex-col items-center justify-center px-6 pb-6">
      <div className="grid size-12 place-items-center rounded-xl border border-ring/25 bg-gradient-to-b from-ring/15 to-transparent text-ring">
        <Network className="size-5" />
      </div>
      <h2 className="mt-5 text-[20px] leading-7 font-semibold tracking-tight">
        Talk to {project.name}
      </h2>
      <p className="mt-2 max-w-md text-center text-[14px] leading-6 text-muted-foreground">
        {project.description}
      </p>

      <div className="mt-8 grid w-full max-w-lg grid-cols-2 gap-3">
        {starters.map((starter) => (
          <button
            key={starter.title}
            type="button"
            onClick={() => onPick(starter.prompt)}
            className="group flex items-start gap-3 rounded-lg border border-border/60 bg-card/30 px-3.5 py-3 text-left transition-colors outline-none hover:border-border hover:bg-card/70 focus-visible:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <starter.icon className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-ring" />
            <span className="min-w-0">
              <span className="block text-[13px] leading-5 font-medium">
                {starter.title}
              </span>
              <span className="mt-0.5 block text-[12px] leading-[1.4] text-muted-foreground">
                {starter.hint}
              </span>
            </span>
          </button>
        ))}
      </div>

      <div className="mt-6 flex items-center gap-1.5 text-[12px] text-muted-foreground">
        <Sparkles className="size-3.5" />
        {runtime === 'live'
          ? `Live ${model ?? 'model'} via OpenCode Go — writes and commands ask first`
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
  models,
  onSelectModel,
  contextWindow,
  running,
  busyElsewhere,
  conversations,
  activeThreadId,
  onSelectThread,
  onNewThread,
  onSend,
  onCompact,
  onCancel,
  onNavigate,
  onOpenService,
  onApproval,
  onCreateProject,
}: ChatPanelProps) {
  const { preference, setPreference } = useTheme()
  const [draft, setDraft] = useState('')
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [commandOutput, setCommandOutput] = useState<string | null>(null)
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const historyRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composerRef = useRef<HTMLFormElement>(null)
  const matchingCommands = matchingChatCommands(draft)
  const activeCommandName =
    matchingCommands.find((command) => command.name === highlighted)?.name ??
    matchingCommands[0]?.name ??
    null
  // Follow the stream only while the user is at the bottom; scrolling up
  // to read must not be undone by the next token.
  const stickToBottom = useRef(true)
  // True while our own smooth scroll is in flight: its intermediate positions
  // are not the user scrolling away.
  const gliding = useRef(false)

  useEffect(() => {
    setDraft('')
    stickToBottom.current = true
    setAwayFromBottom(false)
    setHistoryOpen(false)
  }, [project?.id])

  // The history panel closes like a menu: outside press or Escape.
  useEffect(() => {
    if (!historyOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (historyRef.current?.contains(event.target as Node)) return
      setHistoryOpen(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setHistoryOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [historyOpen])

  const scrollToBottom = (behavior: ScrollBehavior) => {
    const node = scrollRef.current
    if (!node) return
    node.scrollTo({ top: node.scrollHeight, behavior })
    setAwayFromBottom(false)
    if (behavior === 'smooth') {
      gliding.current = true
      window.setTimeout(() => {
        gliding.current = false
      }, 500)
    }
  }

  useEffect(() => {
    if (!stickToBottom.current) return
    // A new user message glides in; streamed tokens snap so the text never
    // drifts away from the cursor.
    const last = messages[messages.length - 1]
    scrollToBottom(last?.role === 'user' ? 'smooth' : 'instant')
  }, [messages, running])

  // A permission request must be in view even if the user scrolled up to read:
  // pull the card at the end of the transcript back to the bottom.
  const pendingApproval = messages.some((message) =>
    (message.approvals ?? []).some((entry) => !entry.result),
  )
  useEffect(() => {
    if (!pendingApproval) return
    stickToBottom.current = true
    scrollToBottom('smooth')
  }, [pendingApproval])

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    if (gliding.current) return
    const node = event.currentTarget
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight
    stickToBottom.current = distance < STICK_DISTANCE
    setAwayFromBottom(distance > JUMP_DISTANCE)
  }

  // A wheel or touch move means the user took over mid-glide; stop treating the
  // glide's positions as ours so their next scroll can pause the follow.
  const releaseGlide = () => {
    gliding.current = false
  }

  const jumpToLatest = () => {
    stickToBottom.current = true
    scrollToBottom('smooth')
  }

  useEffect(() => {
    const node = textareaRef.current
    if (!node) return
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`
  }, [draft])

  if (!project) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ProjectEmptyState onCreate={onCreateProject} />
      </div>
    )
  }

  /**
   * Runs a slash command locally. Commands never reach `onSend`, so the agent
   * only sees real prompts and the transcript stays clean.
   */
  const runCommand = (command: ChatCommand) => {
    setDraft('')
    setCommandOutput(null)
    setHighlighted(null)

    switch (command.name) {
      case 'clear':
        if (running || busyElsewhere) {
          setCommandOutput('Stop the run before starting a new conversation.')
          return
        }
        onNewThread()
        return
      case 'compact': {
        if (running || busyElsewhere) {
          setCommandOutput('Stop the run before compacting the conversation.')
          return
        }
        let floor = 0
        messages.forEach((message, index) => {
          if (message.compact) floor = index + 1
        })
        const fresh = messages
          .slice(floor)
          .some((message) => message.role === 'user' && !message.compact)
        if (!fresh) {
          setCommandOutput('There is nothing new to compact yet.')
          return
        }
        onCompact()
        return
      }
      case 'help':
        setCommandOutput(chatCommandsHelp())
        return
      case 'stop':
        if (running) onCancel()
        else setCommandOutput('Nothing is running right now.')
        return
      case 'copy': {
        const reply = lastAssistantText(messages)
        if (!reply) {
          setCommandOutput('There is no reply to copy yet.')
          return
        }
        if (!navigator.clipboard) {
          setCommandOutput('The clipboard is not available.')
          return
        }
        void navigator.clipboard.writeText(reply).then(
          () => setCommandOutput('Last reply copied to the clipboard.'),
          () => setCommandOutput('The reply could not be copied.'),
        )
        return
      }
      case 'dark':
      case 'light':
      case 'system': {
        if (preference === command.name) {
          setCommandOutput(`The ${command.name} theme is already on.`)
          return
        }
        const node = composerRef.current
        if (node) setThemePreferenceFrom(node, command.name)
        else setPreference(command.name)
        return
      }
      case 'overview':
        onNavigate('overview')
        return
      case 'diagrams':
        onNavigate('diagrams')
        return
      case 'observability':
        onNavigate('observability')
        return
      case 'actions':
        onNavigate('actions')
        return
      case 'permissions':
        onNavigate('permissions')
        return
      case 'settings':
        onNavigate('settings')
        return
    }
  }

  const submit = () => {
    const text = draft.trim()
    if (!text) return
    // A lone slash only opens the command menu; Enter should not send it.
    if (text === '/') return

    const resolution = resolveChatCommand(text)
    if (resolution) {
      if (resolution.type === 'run') {
        runCommand(resolution.command)
        return
      }
      // An ambiguous prefix runs the highlighted entry when the menu is open.
      const picked =
        matchingCommands.find((command) => command.name === highlighted) ??
        matchingCommands[0]
      if (picked) {
        runCommand(picked)
        return
      }
      setDraft('')
      setCommandOutput(
        `Unknown command ${resolution.input}. Type /help to see the available commands.`,
      )
      return
    }

    if (running || busyElsewhere) return
    stickToBottom.current = true
    setCommandOutput(null)
    onSend(text)
    setDraft('')
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submit()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Tab picks from the open command menu: it cycles the highlight when the
    // prefix matches several commands, and runs the only match at once.
    if (
      event.key === 'Tab' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      matchingCommands.length > 0
    ) {
      const only = matchingCommands.length === 1
      // Shift+Tab walks backwards; with a single match it keeps the normal
      // focus move so the user can still leave the composer.
      if (only && event.shiftKey) return

      event.preventDefault()
      if (only) {
        runCommand(matchingCommands[0]!)
        return
      }

      const current = matchingCommands.findIndex(
        (command) => command.name === activeCommandName,
      )
      const step = event.shiftKey ? -1 : 1
      const nextIndex =
        current === -1
          ? step === 1
            ? 0
            : matchingCommands.length - 1
          : (current + step + matchingCommands.length) %
            matchingCommands.length
      setHighlighted(matchingCommands[nextIndex]!.name)
      return
    }

    // An Enter that confirms an IME candidate ends the composition, not the
    // message.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  const pickStarter = (prompt: string) => {
    if (running || busyElsewhere) return
    stickToBottom.current = true
    onSend(prompt)
  }

  const turns = messages.filter(
    (message) => message.role === 'user' && !message.compact,
  ).length
  const contextUsed = contextTokens(messages)
  // Older agent builds report no list: still show the active model as one
  // disabled option instead of dropping the picker entirely.
  const modelOptions =
    models && models.length > 0 ? models : model ? [model] : []

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="app-drag flex h-14 shrink-0 items-center gap-3 border-b border-border/60 px-5">
        <div className="app-no-drag flex min-w-0 items-center gap-2">
          <h1 className="truncate text-[14px] leading-5 font-semibold tracking-tight">
            {project.name}
          </h1>
          <Badge
            variant="outline"
            className={cn(
              'shrink-0 px-1.5 py-0.5 font-mono text-[11px] tracking-wide uppercase',
              environmentBadge[project.environment],
            )}
          >
            {project.environment}
          </Badge>
        </div>
        <span className="hidden items-center gap-1.5 text-[12px] text-muted-foreground md:flex">
          <span className="text-border">/</span>
          {project.provider}
          <span className="text-border">·</span>
          <span className="font-mono">{project.region}</span>
        </span>

        <div className="app-no-drag ml-auto flex shrink-0 items-center gap-2">
          <div ref={historyRef} className="relative">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setHistoryOpen((open) => !open)}
              aria-expanded={historyOpen}
              aria-controls="conversation-menu"
              aria-label="Conversations"
              disabled={running || busyElsewhere}
              className="gap-1.5"
            >
              <History className="size-3.5" />
              <span className="hidden sm:inline">History</span>
              <span className="rounded-sm bg-secondary px-1 font-mono text-[10px] text-muted-foreground">
                {conversations.length}
              </span>
            </Button>

            {historyOpen ? (
              <div
                id="conversation-menu"
                role="menu"
                aria-label="Conversations"
                className="absolute top-full right-0 z-30 mt-1.5 w-80 overflow-hidden rounded-lg border border-border bg-popover shadow-2xl shadow-(--shadow-card)"
              >
                <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
                  <span className="text-[11px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                    Conversations
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setHistoryOpen(false)
                      onNewThread()
                    }}
                    className="h-7 gap-1 px-2 text-[12px]"
                  >
                    <Plus className="size-3.5" />
                    New chat
                  </Button>
                </div>
                <div className="max-h-80 overflow-y-auto p-1">
                  {conversations.length === 0 ? (
                    <p className="px-2 py-3 text-[12px] text-muted-foreground">
                      No conversations yet.
                    </p>
                  ) : (
                    conversations.map((thread) => {
                      const active = thread.id === activeThreadId
                      return (
                        <button
                          key={thread.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            setHistoryOpen(false)
                            if (!active) onSelectThread(thread.id)
                          }}
                          className={cn(
                            'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                            active
                              ? 'bg-accent text-accent-foreground'
                              : 'text-foreground/80 hover:bg-accent/60 hover:text-foreground',
                          )}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12px] leading-4 font-medium">
                              {thread.title}
                            </span>
                            <span className="block text-[10px] leading-4 text-muted-foreground">
                              {relativeTime(thread.updatedAt)}
                            </span>
                          </span>
                          {active ? (
                            <Check className="size-3.5 shrink-0 text-ring" />
                          ) : null}
                        </button>
                      )
                    })
                  )}
                </div>
              </div>
            ) : null}
          </div>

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

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          onWheel={releaseGlide}
          onTouchMove={releaseGlide}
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
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-6">
              {messages.map((message) =>
                message.role === 'user' ? (
                  message.compact ? null : (
                    <UserMessage key={message.id} message={message} />
                  )
                ) : message.compact ? (
                  <CompactedMessage key={message.id} message={message} />
                ) : (
                  <AssistantMessage
                    key={message.id}
                    message={message}
                    runtime={runtime}
                    model={model}
                    onOpenService={onOpenService}
                    onApproval={onApproval}
                  />
                ),
              )}
            </div>
          )}
        </div>

        {awayFromBottom && (
          <button
            type="button"
            onClick={jumpToLatest}
            className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card/95 px-3 py-1.5 text-[12px] font-medium shadow-lg shadow-(--shadow-soft) backdrop-blur transition-colors outline-none hover:border-ring/40 hover:text-ring focus-visible:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring/40"
          >
            <ArrowDown className="size-3.5" />
            Jump to latest
          </button>
        )}
      </div>

      <div className="relative shrink-0 px-6 pb-5">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 -top-10 h-10 bg-gradient-to-t from-background to-transparent"
        />
        <form
          ref={composerRef}
          onSubmit={handleSubmit}
          className="relative mx-auto w-full max-w-3xl"
        >
          {matchingCommands.length > 0 && !busyElsewhere && (
            <CommandMenu
              commands={matchingCommands}
              activeName={activeCommandName}
              onSelect={runCommand}
              onHover={(command) => setHighlighted(command.name)}
            />
          )}
          {commandOutput && (
            <div
              role="status"
              className="mb-2 max-h-60 overflow-y-auto rounded-lg border border-border bg-card px-4 py-3 text-[12px] leading-5 whitespace-pre-line text-muted-foreground shadow-lg shadow-(--shadow-soft)"
            >
              {commandOutput}
            </div>
          )}
          <div className="rounded-xl border border-border bg-card shadow-lg shadow-(--shadow-soft) transition-colors focus-within:border-ring/40 focus-within:shadow-(--shadow-lift)">
            <textarea
              ref={textareaRef}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                // Command output belongs to the last command, not to the next
                // draft the user starts typing.
                if (commandOutput) setCommandOutput(null)
              }}
              onKeyDown={handleKeyDown}
              rows={1}
              disabled={busyElsewhere}
              aria-label="Message"
              placeholder={
                busyElsewhere
                  ? 'A run is active in another project…'
                  : `Ask about ${project.name}…`
              }
              className="max-h-40 min-h-[56px] w-full resize-none bg-transparent px-4 pt-3.5 pb-1.5 text-[14px] leading-6 outline-none placeholder:text-muted-foreground/70 disabled:cursor-not-allowed disabled:opacity-60"
            />
            <div className="flex items-center gap-2 px-3 pt-1 pb-2">
              <div className="flex min-w-0 items-center gap-1.5 pl-1 text-[11px] text-muted-foreground">
                <Sparkles className="size-3 shrink-0" />
                {busyElsewhere ? (
                  <span className="hidden sm:inline">
                    Waiting for the active run to finish
                  </span>
                ) : runtime === 'live' ? (
                  <>
                    <span className="hidden shrink-0 sm:inline">Live run ·</span>
                    {modelOptions.length > 0 ? (
                      <label
                        className="relative flex min-w-0 items-center"
                        title={
                          modelOptions.length > 1
                            ? 'Model used for the next run'
                            : 'The deployment allows only this model'
                        }
                      >
                        <select
                          value={model ?? modelOptions[0]}
                          onChange={(event) =>
                            onSelectModel?.(event.target.value)
                          }
                          disabled={
                            running ||
                            busyElsewhere ||
                            modelOptions.length === 1
                          }
                          aria-label="Model"
                          className="max-w-[11rem] cursor-pointer appearance-none truncate rounded-sm bg-transparent pr-4 font-mono text-[11px] text-foreground outline-none hover:text-ring focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-default disabled:hover:text-foreground"
                        >
                          {modelOptions.map((id) => (
                            <option
                              key={id}
                              value={id}
                              className="bg-card text-foreground"
                            >
                              {id}
                            </option>
                          ))}
                        </select>
                        {modelOptions.length > 1 ? (
                          <ChevronDown
                            className="pointer-events-none absolute right-0 size-3"
                            aria-hidden
                          />
                        ) : null}
                      </label>
                    ) : (
                      <span className="truncate">OpenCode Go</span>
                    )}
                  </>
                ) : (
                  <span className="hidden sm:inline">
                    Mock run · no tools, nothing changes
                  </span>
                )}
              </div>

              <div className="ml-auto flex items-center gap-2">
                <ContextMeter used={contextUsed} limit={contextWindow} />
                <span
                  aria-hidden="true"
                  className="hidden h-3.5 w-px bg-border/70 md:block"
                />
                <span className="hidden items-center gap-1.5 font-mono text-[11px] text-muted-foreground md:flex">
                  <CornerDownLeft className="size-3" />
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
                    className="disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100"
                  >
                    <ArrowUp className="size-4" />
                  </Button>
                )}
              </div>
            </div>
          </div>
          <p className="mt-2.5 text-center text-[11px] leading-4 text-muted-foreground">
            Type / for commands. Rig is a demo; the live agent will ask for
            approval before changing infrastructure.
          </p>
        </form>
      </div>
    </div>
  )
}
