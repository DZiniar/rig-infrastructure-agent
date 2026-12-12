import { randomUUID } from 'node:crypto'
import { db } from './db'
import { isChartSpec, isDiagramSpec, isObservabilitySpec, isStatsSpec } from '@rig/shared'
import type {
  AgentRun,
  ChatEvent,
  CreateProjectInput,
  Project,
  ProjectChart,
  ProjectDiagram,
  ProjectObservability,
  ProjectStats,
  RunEvent,
  RunStatus,
  Thread,
  ThreadDetail,
  ThreadMessage,
  TokenUsage,
  ToolCall,
  TranscriptBlock,
  UpdateProjectInput,
} from '@rig/shared'

/**
 * Project control plane: projects, their threads, persisted messages and agent
 * runs. Every query is scoped by `userId`, so one account never sees another.
 */

export class ProjectNameConflict extends Error {
  constructor(name: string) {
    super(`A project named "${name}" already exists.`)
  }
}

type ProjectRow = {
  id: string
  name: string
  description: string
  environment: string
  health: string
  provider: string
  region: string
  directory: string | null
  access_notes: string
  onboarding_completed_at: number | null
  created_at: number
  updated_at: number
  last_active_at: number
}

type ThreadRow = {
  id: string
  project_id: string
  title: string
  created_at: number
  updated_at: number
}

type MessageRow = {
  id: string
  thread_id: string
  role: 'user' | 'assistant'
  content: string
  status: string | null
  tools: string | null
  blocks: string | null
  input_tokens: number | null
  output_tokens: number | null
  run_id: string | null
  compact: number
  created_at: number
}

type RunRow = {
  id: string
  thread_id: string
  project_id: string
  status: string
  runtime: string
  assistant_message_id: string | null
  model: string | null
  input_tokens: number | null
  output_tokens: number | null
  error: string | null
  started_at: number
  finished_at: number | null
}

export type CreateRunInput = {
  id: string
  userMessageId: string
  assistantMessageId: string
  message: string
  runtime: 'mock' | 'live'
  model?: string | null
  /** The exchange compresses the thread instead of answering it. */
  compact?: boolean
}

export type FinishRunInput = {
  status: RunStatus
  content?: string
  error?: string | null
  usage?: TokenUsage | null
  tools?: ToolCall[]
  blocks?: TranscriptBlock[]
  events?: ChatEvent[]
}

const environmentDefaults: Record<
  string,
  { provider: string; region: string }
> = {
  production: { provider: 'AWS', region: 'eu-central-1' },
  staging: { provider: 'GCP', region: 'europe-west4' },
  development: { provider: 'Local', region: 'kind-rig-dev' },
}

function now(): number {
  return Date.now()
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    environment: row.environment as Project['environment'],
    health: row.health as Project['health'],
    provider: row.provider,
    region: row.region,
    directory: row.directory,
    accessNotes: row.access_notes ?? '',
    onboardingCompletedAt: row.onboarding_completed_at ?? null,
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at,
  }
}

function toThread(row: ThreadRow): Thread {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toMessage(row: MessageRow): ThreadMessage {
  let tools: ToolCall[] | undefined
  if (row.tools) {
    try {
      tools = JSON.parse(row.tools) as ToolCall[]
    } catch {
      tools = undefined
    }
  }

  let blocks: TranscriptBlock[] | undefined
  if (row.blocks) {
    try {
      const parsed = JSON.parse(row.blocks) as unknown
      blocks = Array.isArray(parsed) ? (parsed as TranscriptBlock[]) : undefined
    } catch {
      blocks = undefined
    }
  }

  const usage =
    row.input_tokens != null || row.output_tokens != null
      ? {
          inputTokens: row.input_tokens ?? 0,
          outputTokens: row.output_tokens ?? 0,
        }
      : undefined

  return {
    id: row.id,
    threadId: row.thread_id,
    role: row.role,
    content: row.content,
    createdAt: row.created_at,
    status: (row.status as ThreadMessage['status']) ?? undefined,
    tools,
    blocks,
    usage,
    runId: row.run_id,
    compact: row.compact === 1,
  }
}

function toRun(row: RunRow): AgentRun {
  const usage =
    row.input_tokens != null || row.output_tokens != null
      ? {
          inputTokens: row.input_tokens ?? 0,
          outputTokens: row.output_tokens ?? 0,
        }
      : null

  return {
    id: row.id,
    threadId: row.thread_id,
    projectId: row.project_id,
    status: row.status as RunStatus,
    runtime: row.runtime as AgentRun['runtime'],
    model: row.model,
    usage,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  }
}

export function initProjectSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      environment TEXT NOT NULL DEFAULT 'development',
      health TEXT NOT NULL DEFAULT 'healthy',
      provider TEXT NOT NULL DEFAULT 'Local',
      region TEXT NOT NULL DEFAULT 'kind-rig-dev',
      directory TEXT,
      access_notes TEXT NOT NULL DEFAULT '',
      onboarding_completed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      UNIQUE (user_id, name)
    );
    CREATE INDEX IF NOT EXISTS project_user_idx
      ON project (user_id, last_active_at DESC);

    CREATE TABLE IF NOT EXISTS thread (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project (id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT 'New conversation',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS thread_project_idx
      ON thread (project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS message (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES thread (id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
      run_id TEXT,
      role TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      status TEXT,
      tools TEXT,
      blocks TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      compact INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS message_thread_idx
      ON message (thread_id, created_at);

    CREATE TABLE IF NOT EXISTS run (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES thread (id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES project (id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES user (id) ON DELETE CASCADE,
      assistant_message_id TEXT,
      status TEXT NOT NULL,
      runtime TEXT NOT NULL,
      model TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      error TEXT,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS run_project_idx
      ON run (project_id, started_at DESC);

    CREATE TABLE IF NOT EXISTS run_event (
      run_id TEXT NOT NULL REFERENCES run (id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (run_id, seq)
    );
  `)

  // Existing databases predate project setup; add the new columns once.
  const columns = new Set(
    (
      db.prepare('PRAGMA table_info(project)').all() as { name: string }[]
    ).map((column) => column.name),
  )
  if (!columns.has('directory')) {
    db.exec('ALTER TABLE project ADD COLUMN directory TEXT')
  }
  if (!columns.has('access_notes')) {
    db.exec("ALTER TABLE project ADD COLUMN access_notes TEXT NOT NULL DEFAULT ''")
  }
  if (!columns.has('onboarding_completed_at')) {
    db.exec('ALTER TABLE project ADD COLUMN onboarding_completed_at INTEGER')
  }

  // Older message rows have no transcript blocks; the UI falls back to the
  // flat content plus tool strip for them.
  const messageColumns = new Set(
    (
      db.prepare('PRAGMA table_info(message)').all() as { name: string }[]
    ).map((column) => column.name),
  )
  if (!messageColumns.has('blocks')) {
    db.exec('ALTER TABLE message ADD COLUMN blocks TEXT')
  }
  if (!messageColumns.has('compact')) {
    db.exec(
      'ALTER TABLE message ADD COLUMN compact INTEGER NOT NULL DEFAULT 0',
    )
  }
}

export function listProjects(userId: string): Project[] {
  const rows = db
    .prepare(
      `SELECT * FROM project WHERE user_id = ?
       ORDER BY last_active_at DESC, created_at DESC`,
    )
    .all(userId) as ProjectRow[]
  return rows.map(toProject)
}

export function getProject(userId: string, projectId: string): Project | null {
  const row = db
    .prepare('SELECT * FROM project WHERE id = ? AND user_id = ?')
    .get(projectId, userId) as ProjectRow | undefined
  return row ? toProject(row) : null
}

export function createProject(
  userId: string,
  input: CreateProjectInput,
): Project {
  const name = input.name.trim()
  if (name.length < 2 || name.length > 48) {
    throw new Error('Project name must be between 2 and 48 characters.')
  }
  if (
    db
      .prepare('SELECT 1 FROM project WHERE user_id = ? AND name = ?')
      .get(userId, name)
  ) {
    throw new ProjectNameConflict(name)
  }

  const defaults =
    environmentDefaults[input.environment] ??
    environmentDefaults.development!
  const timestamp = now()
  const directory =
    typeof input.directory === 'string' && input.directory.trim()
      ? input.directory.trim()
      : null
  const project: Project = {
    id: `prj_${randomUUID()}`,
    name,
    description: text(input.description, 'No description yet.'),
    environment: input.environment,
    health: 'healthy',
    provider: defaults.provider,
    region: defaults.region,
    directory,
    accessNotes: '',
    onboardingCompletedAt: null,
    createdAt: timestamp,
    lastActiveAt: timestamp,
  }

  db.transaction(() => {
    db.prepare(
      `INSERT INTO project
        (id, user_id, name, description, environment, health, provider, region,
         directory, access_notes, onboarding_completed_at, created_at,
         updated_at, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      project.id,
      userId,
      project.name,
      project.description,
      project.environment,
      project.health,
      project.provider,
      project.region,
      project.directory,
      project.accessNotes,
      project.onboardingCompletedAt,
      timestamp,
      timestamp,
      timestamp,
    )
    createThread(userId, project.id)
  })()

  return project
}

/**
 * Applies the onboarding result to the project. Only supplied fields change,
 * so the desktop can attach a folder first and save the access notes later.
 */
export function updateProject(
  userId: string,
  projectId: string,
  input: UpdateProjectInput,
): Project | null {
  const current = getProject(userId, projectId)
  if (!current) return null

  const timestamp = now()
  const directory =
    input.directory === undefined
      ? current.directory
      : typeof input.directory === 'string' && input.directory.trim()
        ? input.directory.trim()
        : null
  const accessNotes =
    typeof input.accessNotes === 'string'
      ? input.accessNotes.trim()
      : current.accessNotes
  const onboardingCompletedAt =
    input.complete === true
      ? current.onboardingCompletedAt ?? timestamp
      : current.onboardingCompletedAt

  db.prepare(
    `UPDATE project SET directory = ?, access_notes = ?,
       onboarding_completed_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
  ).run(
    directory,
    accessNotes,
    onboardingCompletedAt,
    timestamp,
    projectId,
    userId,
  )

  return getProject(userId, projectId)
}

/**
 * Delete a project and, through the foreign keys, its threads, messages, runs
 * and run events. The folder on disk is the user's and is never touched.
 */
export function deleteProject(userId: string, projectId: string): boolean {
  const result = db
    .prepare('DELETE FROM project WHERE id = ? AND user_id = ?')
    .run(projectId, userId)
  return result.changes > 0
}

export function listThreads(userId: string, projectId: string): Thread[] {
  const rows = db
    .prepare(
      `SELECT * FROM thread WHERE project_id = ? AND user_id = ?
       ORDER BY updated_at DESC`,
    )
    .all(projectId, userId) as ThreadRow[]
  return rows.map(toThread)
}

export function createThread(userId: string, projectId: string): Thread {
  if (!getProject(userId, projectId)) {
    throw new Error('Project not found.')
  }
  const timestamp = now()
  const thread: Thread = {
    id: `thr_${randomUUID()}`,
    projectId,
    title: 'New conversation',
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  db.prepare(
    `INSERT INTO thread (id, project_id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    thread.id,
    thread.projectId,
    userId,
    thread.title,
    thread.createdAt,
    thread.updatedAt,
  )
  return thread
}

/** The project keeps one default thread; agents start new ones explicitly. */
export function ensureThread(userId: string, projectId: string): Thread {
  const row = db
    .prepare(
      `SELECT * FROM thread WHERE project_id = ? AND user_id = ?
       ORDER BY created_at LIMIT 1`,
    )
    .get(projectId, userId) as ThreadRow | undefined
  return row ? toThread(row) : createThread(userId, projectId)
}

export function getThread(
  userId: string,
  threadId: string,
): ThreadDetail | null {
  const row = db
    .prepare('SELECT * FROM thread WHERE id = ? AND user_id = ?')
    .get(threadId, userId) as ThreadRow | undefined
  if (!row) return null

  const messages = db
    .prepare(
      'SELECT * FROM message WHERE thread_id = ? ORDER BY created_at, rowid',
    )
    .all(threadId) as MessageRow[]

  const runs = db
    .prepare(
      `SELECT * FROM run WHERE thread_id = ?
       ORDER BY started_at DESC LIMIT 50`,
    )
    .all(threadId) as RunRow[]

  return {
    thread: toThread(row),
    messages: messages.map(toMessage),
    runs: runs.map(toRun),
  }
}

export function getProjectThread(
  userId: string,
  projectId: string,
): ThreadDetail | null {
  if (!getProject(userId, projectId)) return null
  const thread = ensureThread(userId, projectId)
  return getThread(userId, thread.id)
}

export function createRun(
  userId: string,
  projectId: string,
  threadId: string,
  input: CreateRunInput,
): ThreadDetail {
  const thread = db
    .prepare('SELECT * FROM thread WHERE id = ? AND user_id = ?')
    .get(threadId, userId) as ThreadRow | undefined
  if (!thread || thread.project_id !== projectId) {
    throw new Error('Thread not found.')
  }
  if (!getProject(userId, projectId)) {
    throw new Error('Project not found.')
  }

  const timestamp = now()
  const compact = input.compact ? 1 : 0
  const title =
    thread.title === 'New conversation' && !compact
      ? input.message.trim().replace(/\s+/g, ' ').slice(0, 60) || thread.title
      : thread.title

  db.transaction(() => {
    db.prepare(
      `INSERT INTO message
        (id, thread_id, user_id, run_id, role, content, compact, created_at)
       VALUES (?, ?, ?, ?, 'user', ?, ?, ?)`,
    ).run(
      input.userMessageId,
      threadId,
      userId,
      input.id,
      input.message,
      compact,
      timestamp,
    )
    db.prepare(
      `INSERT INTO message
        (id, thread_id, user_id, run_id, role, content, status, compact,
         created_at)
       VALUES (?, ?, ?, ?, 'assistant', '', 'planning', ?, ?)`,
    ).run(
      input.assistantMessageId,
      threadId,
      userId,
      input.id,
      compact,
      timestamp,
    )
    db.prepare(
      `INSERT INTO run
        (id, thread_id, project_id, user_id, assistant_message_id, status,
         runtime, model, started_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
    ).run(
      input.id,
      threadId,
      projectId,
      userId,
      input.assistantMessageId,
      input.runtime,
      input.model ?? null,
      timestamp,
      timestamp,
    )
    db.prepare(
      'UPDATE thread SET title = ?, updated_at = ? WHERE id = ?',
    ).run(title, timestamp, threadId)
    db.prepare(
      'UPDATE project SET last_active_at = ?, updated_at = ? WHERE id = ?',
    ).run(timestamp, timestamp, projectId)
  })()

  const detail = getThread(userId, threadId)
  if (!detail) throw new Error('Thread not found.')
  return detail
}

export function finishRun(
  userId: string,
  runId: string,
  input: FinishRunInput,
): AgentRun | null {
  const row = db
    .prepare('SELECT * FROM run WHERE id = ? AND user_id = ?')
    .get(runId, userId) as RunRow | undefined
  if (!row) return null

  const timestamp = now()
  const inputTokens = input.usage?.inputTokens ?? null
  const outputTokens = input.usage?.outputTokens ?? null
  const assistantStatus =
    input.status === 'error'
      ? 'done'
      : input.status === 'done'
        ? 'done'
        : 'done'

  db.transaction(() => {
    db.prepare(
      `UPDATE run SET status = ?, input_tokens = ?, output_tokens = ?,
        error = ?, finished_at = ? WHERE id = ?`,
    ).run(
      input.status,
      inputTokens,
      outputTokens,
      input.error ?? null,
      timestamp,
      runId,
    )

    if (row.assistant_message_id) {
      db.prepare(
        `UPDATE message SET content = ?, status = ?, input_tokens = ?,
          output_tokens = ?, tools = ?, blocks = ? WHERE id = ?`,
      ).run(
        input.content ?? '',
        assistantStatus,
        inputTokens,
        outputTokens,
        input.tools?.length ? JSON.stringify(input.tools) : null,
        input.blocks?.length ? JSON.stringify(input.blocks) : null,
        row.assistant_message_id,
      )
    }

    if (input.events?.length) {
      const current = db
        .prepare('SELECT max(seq) AS seq FROM run_event WHERE run_id = ?')
        .get(runId) as { seq: number | null }
      let seq = (current.seq ?? 0) + 1
      const insert = db.prepare(
        `INSERT OR IGNORE INTO run_event (run_id, seq, type, payload, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      for (const event of input.events) {
        insert.run(
          runId,
          seq,
          event.type,
          JSON.stringify(event),
          timestamp,
        )
        seq += 1
      }
    }
  })()

  const updated = db
    .prepare('SELECT * FROM run WHERE id = ?')
    .get(runId) as RunRow
  return toRun(updated)
}

export function listRuns(userId: string, projectId: string): AgentRun[] {
  const rows = db
    .prepare(
      `SELECT * FROM run WHERE project_id = ? AND user_id = ?
       ORDER BY started_at DESC LIMIT 50`,
    )
    .all(projectId, userId) as RunRow[]
  return rows.map(toRun)
}

export function getRun(userId: string, runId: string): AgentRun | null {
  const row = db
    .prepare('SELECT * FROM run WHERE id = ? AND user_id = ?')
    .get(runId, userId) as RunRow | undefined
  return row ? toRun(row) : null
}

/** Persisted NDJSON events for one run, including tool output artifacts. */
export function listRunEvents(userId: string, runId: string): RunEvent[] {
  const owned = getRun(userId, runId)
  if (!owned) return []
  const rows = db
    .prepare(
      'SELECT seq, payload, created_at FROM run_event WHERE run_id = ? ORDER BY seq',
    )
    .all(runId) as { seq: number; payload: string; created_at: number }[]

  const events: RunEvent[] = []
  for (const row of rows) {
    try {
      events.push({
        seq: row.seq,
        event: JSON.parse(row.payload) as RunEvent['event'],
        createdAt: row.created_at,
      })
    } catch {
      // A corrupt row must not hide the rest of the run log.
    }
  }
  return events
}

/**
 * Charts the agent rendered in one project, newest first. They live in the run
 * log, so the Overview page reads the same events the chat produced and a
 * restart loses nothing.
 */
export function listProjectCharts(
  userId: string,
  projectId: string,
  limit = 12,
): ProjectChart[] {
  const rows = db
    .prepare(
      `SELECT re.run_id, re.payload, re.created_at
       FROM run_event re
       JOIN run r ON r.id = re.run_id
       WHERE r.project_id = ? AND r.user_id = ? AND re.type = 'chart'
       ORDER BY re.created_at DESC, re.seq DESC
       LIMIT ?`,
    )
    .all(projectId, userId, Math.max(1, Math.min(limit, 50))) as {
    run_id: string
    payload: string
    created_at: number
  }[]

  const charts: ProjectChart[] = []
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload) as { chart?: unknown }
      if (!isChartSpec(payload.chart)) continue
      charts.push({
        runId: row.run_id,
        chart: payload.chart,
        createdAt: row.created_at,
      })
    } catch {
      // A corrupt row must not hide the charts around it.
    }
  }
  return charts
}

/**
 * Metric tiles the agent saved in one project, newest first. They live in the
 * same run log as the charts, so a restart loses nothing.
 */
export function listProjectStats(
  userId: string,
  projectId: string,
  limit = 12,
): ProjectStats[] {
  const rows = db
    .prepare(
      `SELECT re.run_id, re.payload, re.created_at
       FROM run_event re
       JOIN run r ON r.id = re.run_id
       WHERE r.project_id = ? AND r.user_id = ? AND re.type = 'stats'
       ORDER BY re.created_at DESC, re.seq DESC
       LIMIT ?`,
    )
    .all(projectId, userId, Math.max(1, Math.min(limit, 50))) as {
    run_id: string
    payload: string
    created_at: number
  }[]

  const stats: ProjectStats[] = []
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload) as { stats?: unknown }
      if (!isStatsSpec(payload.stats)) continue
      stats.push({
        runId: row.run_id,
        stats: payload.stats,
        createdAt: row.created_at,
      })
    } catch {
      // A corrupt row must not hide the tiles around it.
    }
  }
  return stats
}

/**
 * Diagrams the agent saved in one project, newest first. They live in the same
 * run log as charts and tiles, so the Diagrams page and the agent's read tool
 * see exactly what earlier runs produced.
 */
export function listProjectDiagrams(
  userId: string,
  projectId: string,
  limit = 12,
): ProjectDiagram[] {
  const rows = db
    .prepare(
      `SELECT re.run_id, re.payload, re.created_at
       FROM run_event re
       JOIN run r ON r.id = re.run_id
       WHERE r.project_id = ? AND r.user_id = ? AND re.type = 'diagram'
       ORDER BY re.created_at DESC, re.seq DESC
       LIMIT 200`,
    )
    .all(projectId, userId) as {
    run_id: string
    payload: string
    created_at: number
  }[]

  const pageSize = Math.max(1, Math.min(limit, 50))
  const diagrams: ProjectDiagram[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload) as { diagram?: unknown }
      if (!isDiagramSpec(payload.diagram)) continue
      // An edit keeps the same diagram id, so only the newest version shows.
      if (seen.has(payload.diagram.id)) continue
      seen.add(payload.diagram.id)
      diagrams.push({
        runId: row.run_id,
        diagram: payload.diagram,
        createdAt: row.created_at,
      })
      if (diagrams.length >= pageSize) break
    } catch {
      // A corrupt row must not hide the diagrams around it.
    }
  }
  return diagrams
}

/**
 * Observability dashboards the agent saved in one project, newest first. Like
 * diagrams, an update keeps the same id and only the newest version shows.
 */
export function listProjectObservability(
  userId: string,
  projectId: string,
  limit = 12,
): ProjectObservability[] {
  const rows = db
    .prepare(
      `SELECT re.run_id, re.payload, re.created_at
       FROM run_event re
       JOIN run r ON r.id = re.run_id
       WHERE r.project_id = ? AND r.user_id = ? AND re.type = 'observability'
       ORDER BY re.created_at DESC, re.seq DESC
       LIMIT 200`,
    )
    .all(projectId, userId) as {
    run_id: string
    payload: string
    created_at: number
  }[]

  const pageSize = Math.max(1, Math.min(limit, 50))
  const dashboards: ProjectObservability[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload) as { observability?: unknown }
      if (!isObservabilitySpec(payload.observability)) continue
      if (seen.has(payload.observability.id)) continue
      seen.add(payload.observability.id)
      dashboards.push({
        runId: row.run_id,
        observability: payload.observability,
        createdAt: row.created_at,
      })
      if (dashboards.length >= pageSize) break
    } catch {
      // A corrupt row must not hide the dashboards around it.
    }
  }
  return dashboards
}
