import type {
  ApprovalRequest,
  ApprovalResult,
  ChartSpec,
  ChatStatus,
  RunArtifact,
  TokenUsage,
  ToolCall,
  TranscriptBlock,
} from '@rig/shared'

export type PendingApproval = {
  request: ApprovalRequest
  result?: ApprovalResult
}

export type UiMessage = {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  tools?: ToolCall[]
  blocks?: TranscriptBlock[]
  artifacts?: RunArtifact[]
  charts?: ChartSpec[]
  approvals?: PendingApproval[]
  status?: ChatStatus
  compact?: boolean
  streaming?: boolean
  usage?: TokenUsage
}

export type ActiveRun = {
  runId: string
  projectId: string
  assistantId: string
}

export type WorkspacePage =
  | 'chat'
  | 'overview'
  | 'diagrams'
  | 'actions'
  | 'observability'
  | 'permissions'
  | 'settings'

export const STATUS_LABEL: Record<ChatStatus, string> = {
  planning: 'Planning the run',
  thinking: 'Thinking',
  executing: 'Writing the answer',
  done: 'Done',
}

export function relativeTime(timestamp: number): string {
  const seconds = Math.round((Date.now() - timestamp) / 1000)
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  return `${days}d ago`
}

export function compactNumber(value: number): string {
  return new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value)
}
