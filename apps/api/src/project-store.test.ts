import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The store talks to one SQLite file per process. Point it at a throwaway file
 * before importing the module so the suite never touches `data/auth.db`.
 */
const databaseDirectory = mkdtempSync(join(tmpdir(), 'rig-api-test-'))
process.env.AUTH_DB_PATH = join(databaseDirectory, 'auth.db')

const { db } = await import('./db')
const store = await import('./project-store')
const { createProject, finishRun, initProjectSchema } = store

const userA = 'user_a'
const userB = 'user_b'

function project(
  userId = userA,
  input: Parameters<typeof createProject>[1] = {
    name: 'checkout-lab',
    description: 'Mock checkout stack',
    environment: 'staging',
  },
) {
  return createProject(userId, input)
}

function prepareDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY);
    DELETE FROM run_event;
    DELETE FROM run;
    DELETE FROM message;
    DELETE FROM thread;
    DELETE FROM project;
    DELETE FROM user;
  `)
  db.prepare('INSERT INTO user (id) VALUES (?)').run(userA)
  db.prepare('INSERT INTO user (id) VALUES (?)').run(userB)
}

beforeAll(() => {
  db.exec('CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY)')
  initProjectSchema()
})

beforeEach(prepareDatabase)

afterAll(() => {
  db.close()
  rmSync(databaseDirectory, { recursive: true, force: true })
})

describe('createProject', () => {
  it('fills environment defaults and starts a default thread', () => {
    const created = project(userA, {
      name: '  checkout-lab  ',
      description: '   ',
      environment: 'staging',
      directory: '  /srv/checkout  ',
    })

    expect(created).toMatchObject({
      name: 'checkout-lab',
      description: 'No description yet.',
      environment: 'staging',
      provider: 'GCP',
      region: 'europe-west4',
      directory: '/srv/checkout',
      accessNotes: '',
      onboardingCompletedAt: null,
    })
    expect(created.id).toMatch(/^prj_/)

    const threads = store.listThreads(userA, created.id)
    expect(threads).toHaveLength(1)
    expect(threads[0]).toMatchObject({
      projectId: created.id,
      title: 'New conversation',
    })
  })

  it('uses the production and development defaults', () => {
    expect(
      project(userA, {
        name: 'payments',
        description: '',
        environment: 'production',
      }),
    ).toMatchObject({ provider: 'AWS', region: 'eu-central-1' })

    expect(
      project(userA, {
        name: 'local',
        description: '',
        environment: 'development',
      }),
    ).toMatchObject({ provider: 'Local', region: 'kind-rig-dev' })
  })

  it('rejects names outside 2-48 characters', () => {
    expect(() =>
      project(userA, { name: 'x', description: '', environment: 'staging' }),
    ).toThrow(/between 2 and 48/)
    expect(() =>
      project(userA, {
        name: 'x'.repeat(49),
        description: '',
        environment: 'staging',
      }),
    ).toThrow(/between 2 and 48/)
  })

  it('rejects a duplicate name for the same user only', () => {
    project(userA, {
      name: 'checkout-lab',
      description: '',
      environment: 'staging',
    })

    expect(() =>
      project(userA, {
        name: 'checkout-lab',
        description: '',
        environment: 'staging',
      }),
    ).toThrow(store.ProjectNameConflict)

    expect(() =>
      project(userB, {
        name: 'checkout-lab',
        description: '',
        environment: 'staging',
      }),
    ).not.toThrow()
  })
})

describe('project scoping', () => {
  it('never returns another user\'s projects', () => {
    const created = project(userA)

    expect(store.listProjects(userA)).toHaveLength(1)
    expect(store.listProjects(userB)).toEqual([])
    expect(store.getProject(userB, created.id)).toBeNull()
    expect(store.updateProject(userB, created.id, { accessNotes: 'x' })).toBeNull()
  })

  it('updates only the supplied onboarding fields', () => {
    const created = project(userA)

    const updated = store.updateProject(userA, created.id, {
      directory: '  /srv/demo  ',
      accessNotes: '  make up  ',
      complete: true,
    })

    expect(updated).toMatchObject({
      directory: '/srv/demo',
      accessNotes: 'make up',
    })
    expect(updated?.onboardingCompletedAt).toEqual(expect.any(Number))

    const completedAt = updated?.onboardingCompletedAt
    const later = store.updateProject(userA, created.id, {
      accessNotes: 'make dev',
    })
    expect(later?.accessNotes).toBe('make dev')
    expect(later?.directory).toBe('/srv/demo')
    expect(later?.onboardingCompletedAt).toBe(completedAt)
  })

  it('returns null for an unknown project', () => {
    expect(store.getProject(userA, 'prj_missing')).toBeNull()
    expect(store.updateProject(userA, 'prj_missing', { complete: true })).toBeNull()
  })
})

describe('threads and runs', () => {
  it('persists both messages and the running run', () => {
    const created = project(userA)
    const thread = store.listThreads(userA, created.id)[0]!

    const detail = store.createRun(userA, created.id, thread.id, {
      id: 'run_1',
      userMessageId: 'msg_user',
      assistantMessageId: 'msg_assistant',
      message: 'deploy the new release',
      runtime: 'live',
      model: 'hy4-flash',
    })

    expect(detail.thread.title).toBe('deploy the new release')
    expect(detail.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ])
    expect(detail.messages[0]).toMatchObject({
      id: 'msg_user',
      content: 'deploy the new release',
      runId: 'run_1',
    })
    expect(detail.messages[1]).toMatchObject({
      id: 'msg_assistant',
      content: '',
      status: 'planning',
      runId: 'run_1',
    })
    expect(detail.runs[0]).toMatchObject({
      id: 'run_1',
      status: 'running',
      runtime: 'live',
      model: 'hy4-flash',
      usage: null,
      finishedAt: null,
    })
  })

  it('marks a compaction exchange without renaming the thread', () => {
    const created = project(userA)
    const thread = store.listThreads(userA, created.id)[0]!
    store.createRun(userA, created.id, thread.id, {
      id: 'run_plain',
      userMessageId: 'msg_plain_user',
      assistantMessageId: 'msg_plain_assistant',
      message: 'check the gateway',
      runtime: 'mock',
    })
    finishRun(userA, 'run_plain', { status: 'done', content: 'Healthy.' })

    const detail = store.createRun(userA, created.id, thread.id, {
      id: 'run_compact',
      userMessageId: 'msg_compact_user',
      assistantMessageId: 'msg_compact_assistant',
      message: 'Summarize the conversation so far.',
      runtime: 'live',
      compact: true,
    })

    expect(detail.thread.title).toBe('check the gateway')
    const compactMessages = detail.messages.filter(
      (message) => message.compact,
    )
    expect(compactMessages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
    ])
    expect(
      detail.messages.filter((message) => !message.compact).map((message) => message.id),
    ).toEqual(['msg_plain_user', 'msg_plain_assistant'])
  })

  it('finalizes a run with content, usage, tools and events', () => {
    const created = project(userA)
    const thread = store.listThreads(userA, created.id)[0]!
    store.createRun(userA, created.id, thread.id, {
      id: 'run_1',
      userMessageId: 'msg_user',
      assistantMessageId: 'msg_assistant',
      message: 'check the gateway',
      runtime: 'mock',
    })

    const finished = finishRun(userA, 'run_1', {
      status: 'done',
      content: 'The gateway is healthy.',
      usage: { inputTokens: 120, outputTokens: 30 },
      tools: [
        {
          id: 'tool_1',
          name: 'read_file',
          detail: 'README.md',
          state: 'done',
        },
      ],
      blocks: [
        { kind: 'text', text: 'Checking ' },
        { kind: 'tool', toolId: 'tool_1' },
        { kind: 'text', text: 'The gateway is healthy.' },
      ],
      events: [
        { type: 'status', status: 'planning' },
        { type: 'text', delta: 'The gateway is healthy.' },
        { type: 'done', usage: { inputTokens: 120, outputTokens: 30 } },
      ],
    })

    expect(finished).toMatchObject({
      id: 'run_1',
      status: 'done',
      usage: { inputTokens: 120, outputTokens: 30 },
      error: null,
    })
    expect(finished?.finishedAt).toEqual(expect.any(Number))

    const detail = store.getThread(userA, thread.id)!
    const assistant = detail.messages.find((message) => message.role === 'assistant')
    expect(assistant).toMatchObject({
      content: 'The gateway is healthy.',
      status: 'done',
      usage: { inputTokens: 120, outputTokens: 30 },
    })
    expect(assistant?.tools).toEqual([
      expect.objectContaining({ name: 'read_file', detail: 'README.md' }),
    ])
    expect(assistant?.blocks).toEqual([
      { kind: 'text', text: 'Checking ' },
      { kind: 'tool', toolId: 'tool_1' },
      { kind: 'text', text: 'The gateway is healthy.' },
    ])

    const events = db
      .prepare('SELECT seq, type FROM run_event WHERE run_id = ? ORDER BY seq')
      .all('run_1')
    expect(events).toEqual([
      { seq: 1, type: 'status' },
      { seq: 2, type: 'text' },
      { seq: 3, type: 'done' },
    ])
    expect(store.listRuns(userA, created.id)).toHaveLength(1)
    expect(store.listRuns(userA, created.id)[0]?.status).toBe('done')
  })

  it('keeps streamed output and artifacts in the run log', () => {
    const created = project(userA)
    const thread = store.listThreads(userA, created.id)[0]!
    store.createRun(userA, created.id, thread.id, {
      id: 'run_log',
      userMessageId: 'msg_user_log',
      assistantMessageId: 'msg_assistant_log',
      message: 'show the containers',
      runtime: 'live',
    })

    finishRun(userA, 'run_log', {
      status: 'done',
      tools: [
        {
          id: 'tool_1',
          name: 'run_command',
          detail: 'docker ps',
          state: 'done',
          output: 'CONTAINER ID   IMAGE\n',
        },
      ],
      events: [
        { type: 'tool', tool: { id: 'tool_1', name: 'run_command', detail: 'docker ps', state: 'running' } },
        { type: 'tool_output', name: 'run_command', stream: 'stdout', delta: 'CONTAINER ID   IMAGE\n' },
        {
          type: 'artifact',
          artifact: {
            id: 'artifact_1',
            runId: 'run_log',
            kind: 'command_output',
            title: 'run_command: docker ps',
            content: 'CONTAINER ID   IMAGE\n',
            truncated: false,
            createdAt: 1,
          },
        },
        { type: 'done' },
      ],
    })

    const events = store.listRunEvents(userA, 'run_log')
    expect(events.map((event) => event.event.type)).toEqual([
      'tool',
      'tool_output',
      'artifact',
      'done',
    ])
    expect(events[2]?.event).toMatchObject({
      type: 'artifact',
      artifact: { id: 'artifact_1' },
    })
    expect(store.listRunEvents(userB, 'run_log')).toEqual([])
  })

  it('lists the charts the agent rendered, newest first and per user', () => {
    const created = project(userA)
    const other = project(userA, {
      name: 'payments',
      description: '',
      environment: 'production',
    })
    const thread = store.listThreads(userA, created.id)[0]!

    store.createRun(userA, created.id, thread.id, {
      id: 'run_chart',
      userMessageId: 'msg_user_chart',
      assistantMessageId: 'msg_assistant_chart',
      message: 'chart spend by service',
      runtime: 'live',
    })
    finishRun(userA, 'run_chart', {
      status: 'done',
      events: [
        {
          type: 'chart',
          chart: {
            title: 'Spend by service',
            unit: 'USD',
            kind: 'bar',
            points: [
              { label: 'compute', value: 412.8 },
              { label: 'storage', value: 88.1 },
            ],
          },
        },
        { type: 'done' },
      ],
    })

    const charts = store.listProjectCharts(userA, created.id)
    expect(charts).toHaveLength(1)
    expect(charts[0]).toMatchObject({
      runId: 'run_chart',
      chart: {
        title: 'Spend by service',
        unit: 'USD',
        kind: 'bar',
      },
    })
    expect(charts[0]?.chart.points).toHaveLength(2)
    expect(charts[0]?.createdAt).toEqual(expect.any(Number))

    expect(store.listProjectCharts(userB, created.id)).toEqual([])
    expect(store.listProjectCharts(userA, other.id)).toEqual([])
  })

  it('lists the metric tiles the agent saved, newest first and per user', () => {
    const created = project(userA)
    const other = project(userA, {
      name: 'payments',
      description: '',
      environment: 'production',
    })
    const thread = store.listThreads(userA, created.id)[0]!

    store.createRun(userA, created.id, thread.id, {
      id: 'run_stats',
      userMessageId: 'msg_user_stats',
      assistantMessageId: 'msg_assistant_stats',
      message: 'show the headline metrics',
      runtime: 'live',
    })
    finishRun(userA, 'run_stats', {
      status: 'done',
      events: [
        {
          type: 'stats',
          stats: {
            items: [
              {
                label: 'Availability',
                value: '99.98%',
                hint: 'Last 30 days',
              },
              { label: 'Spend', value: '$18.4k', trend: 'up', change: '6.2%' },
            ],
          },
        },
        { type: 'done' },
      ],
    })

    const stats = store.listProjectStats(userA, created.id)
    expect(stats).toHaveLength(1)
    expect(stats[0]).toMatchObject({
      runId: 'run_stats',
      stats: {
        items: [
          { label: 'Availability', value: '99.98%' },
          { label: 'Spend', value: '$18.4k', trend: 'up' },
        ],
      },
    })
    expect(stats[0]?.createdAt).toEqual(expect.any(Number))

    expect(store.listProjectStats(userB, created.id)).toEqual([])
    expect(store.listProjectStats(userA, other.id)).toEqual([])
  })

  it('lists the diagrams the agent saved, newest first and per user', () => {
    const created = project(userA)
    const other = project(userA, {
      name: 'payments',
      description: '',
      environment: 'production',
    })
    const thread = store.listThreads(userA, created.id)[0]!

    store.createRun(userA, created.id, thread.id, {
      id: 'run_diagram',
      userMessageId: 'msg_user_diagram',
      assistantMessageId: 'msg_assistant_diagram',
      message: 'draw the request flow',
      runtime: 'live',
    })
    finishRun(userA, 'run_diagram', {
      status: 'done',
      events: [
        {
          type: 'diagram',
          diagram: {
            id: 'd-request-flow',
            title: 'Request flow',
            kind: 'flow',
            nodes: [
              { id: 'client', label: 'Client', kind: 'actor' },
              { id: 'api', label: 'API', kind: 'service' },
              { id: 'db', label: 'Postgres', kind: 'database' },
            ],
            edges: [
              { from: 'client', to: 'api', label: 'HTTPS' },
              { from: 'api', to: 'db', label: 'SQL', style: 'dashed' },
            ],
          },
        },
        { type: 'done' },
      ],
    })

    const diagrams = store.listProjectDiagrams(userA, created.id)
    expect(diagrams).toHaveLength(1)
    expect(diagrams[0]).toMatchObject({
      runId: 'run_diagram',
      diagram: {
        title: 'Request flow',
        kind: 'flow',
      },
    })
    expect(diagrams[0]?.diagram.nodes).toHaveLength(3)
    expect(diagrams[0]?.diagram.edges[1]).toEqual({
      from: 'api',
      to: 'db',
      label: 'SQL',
      style: 'dashed',
    })
    expect(diagrams[0]?.createdAt).toEqual(expect.any(Number))

    expect(store.listProjectDiagrams(userB, created.id)).toEqual([])
    expect(store.listProjectDiagrams(userA, other.id)).toEqual([])
  })

  it('keeps only the newest version of an edited diagram', () => {
    const created = project(userA)
    const thread = store.listThreads(userA, created.id)[0]!

    store.createRun(userA, created.id, thread.id, {
      id: 'run_diagram_edit',
      userMessageId: 'msg_user_diagram_edit',
      assistantMessageId: 'msg_assistant_diagram_edit',
      message: 'add the cache to the diagram',
      runtime: 'live',
    })
    const version = (title: string) => ({
      type: 'diagram' as const,
      diagram: {
        id: 'd-request-flow',
        title,
        kind: 'flow' as const,
        nodes: [{ id: 'api', label: 'API', kind: 'service' as const }],
        edges: [],
      },
    })
    finishRun(userA, 'run_diagram_edit', {
      status: 'done',
      events: [version('Before'), version('After'), { type: 'done' }],
    })

    const diagrams = store.listProjectDiagrams(userA, created.id)
    expect(diagrams).toHaveLength(1)
    expect(diagrams[0]?.diagram).toMatchObject({
      id: 'd-request-flow',
      title: 'After',
    })
  })

  it('can finish a run as cancelled or failed', () => {
    const created = project(userA)
    const thread = store.listThreads(userA, created.id)[0]!
    for (const [index, status] of (['cancelled', 'error'] as const).entries()) {
      store.createRun(userA, created.id, thread.id, {
        id: `run_${status}`,
        userMessageId: `msg_user_${index}`,
        assistantMessageId: `msg_assistant_${index}`,
        message: `run ${status}`,
        runtime: 'mock',
      })
      const finished = finishRun(userA, `run_${status}`, {
        status,
        error: status === 'error' ? 'Agent service unavailable.' : null,
      })
      expect(finished).toMatchObject({
        status,
        error: status === 'error' ? 'Agent service unavailable.' : null,
      })
    }
  })

  it('rejects a thread that belongs to another project or user', () => {
    const first = project(userA, {
      name: 'first',
      description: '',
      environment: 'staging',
    })
    const second = project(userA, {
      name: 'second',
      description: '',
      environment: 'staging',
    })
    const thread = store.listThreads(userA, first.id)[0]!

    expect(() =>
      store.createRun(userA, second.id, thread.id, {
        id: 'run_1',
        userMessageId: 'msg_user',
        assistantMessageId: 'msg_assistant',
        message: 'hello',
        runtime: 'mock',
      }),
    ).toThrow(/Thread not found/)

    expect(() => store.getThread(userB, thread.id)).not.toThrow()
    expect(store.getThread(userB, thread.id)).toBeNull()
    expect(finishRun(userB, 'run_1', { status: 'done' })).toBeNull()
  })

  it('recreates the default thread when a project has none', () => {
    const created = project(userA)
    db.prepare('DELETE FROM thread WHERE project_id = ?').run(created.id)

    const detail = store.getProjectThread(userA, created.id)
    expect(detail?.thread.projectId).toBe(created.id)
    expect(store.listThreads(userA, created.id)).toHaveLength(1)
  })
})

describe('deleteProject', () => {
  it('removes the project, its conversations, runs and events', () => {
    const created = project(userA)
    const thread = store.listThreads(userA, created.id)[0]!
    store.createRun(userA, created.id, thread.id, {
      id: 'run_1',
      userMessageId: 'msg_user',
      assistantMessageId: 'msg_assistant',
      message: 'check the gateway',
      runtime: 'mock',
    })
    finishRun(userA, 'run_1', {
      status: 'done',
      content: 'Healthy.',
      events: [{ type: 'text', delta: 'Healthy.' }],
    })

    expect(store.deleteProject(userA, created.id)).toBe(true)

    expect(store.listProjects(userA)).toEqual([])
    expect(store.getThread(userA, thread.id)).toBeNull()
    expect(store.listRuns(userA, created.id)).toEqual([])
    expect(store.listRunEvents(userA, 'run_1')).toEqual([])
  })

  it('lists observability dashboards, keeps the newest version and scopes by user', () => {
    const created = project(userA)
    const other = project(userA, {
      name: 'payments',
      description: '',
      environment: 'production',
    })
    const thread = store.listThreads(userA, created.id)[0]!
    const base = {
      id: 'obs-api',
      title: 'checkout-api',
      generatedAt: 1,
      range: { from: 1, to: 2 },
      source: 'loki' as const,
      panels: [
        {
          id: 'requests',
          title: 'Requests',
          unit: 'rpm',
          kind: 'line' as const,
          series: [{ name: 'api', points: [{ t: 1, v: 10 }] }],
        },
      ],
      logs: [
        {
          timestamp: 1,
          level: 'error' as const,
          service: 'checkout-api',
          message: 'upstream timeout',
        },
      ],
    }

    store.createRun(userA, created.id, thread.id, {
      id: 'run_obs',
      userMessageId: 'msg_user_obs',
      assistantMessageId: 'msg_assistant_obs',
      message: 'scan observability',
      runtime: 'live',
    })
    finishRun(userA, 'run_obs', {
      status: 'done',
      events: [
        { type: 'observability', observability: base },
        {
          type: 'observability',
          observability: { ...base, title: 'checkout-api (2)' },
        },
        { type: 'done' },
      ],
    })

    const dashboards = store.listProjectObservability(userA, created.id)
    expect(dashboards).toHaveLength(1)
    expect(dashboards[0]).toMatchObject({
      runId: 'run_obs',
      observability: {
        id: 'obs-api',
        title: 'checkout-api (2)',
        source: 'loki',
      },
    })
    expect(dashboards[0]?.observability.panels).toHaveLength(1)
    expect(dashboards[0]?.observability.logs).toHaveLength(1)
    expect(dashboards[0]?.createdAt).toEqual(expect.any(Number))

    expect(store.listProjectObservability(userB, created.id)).toEqual([])
    expect(store.listProjectObservability(userA, other.id)).toEqual([])
  })

  it('leaves another user\'s project and unknown ids alone', () => {
    const created = project(userA)

    expect(store.deleteProject(userB, created.id)).toBe(false)
    expect(store.deleteProject(userA, 'prj_missing')).toBe(false)
    expect(store.listProjects(userA)).toHaveLength(1)
  })
})
