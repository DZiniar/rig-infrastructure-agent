import { describe, expect, it } from 'vitest'
import { mockAgentRun } from './mock-agent'
import type { ChatEvent, ChatRequest, Project } from './types'

const project: Project = {
  id: 'project_1',
  name: 'checkout-lab',
  description: 'Mock checkout stack',
  environment: 'staging',
  health: 'healthy',
  provider: 'docker',
  region: 'local',
  directory: null,
  accessNotes: '',
  onboardingCompletedAt: 1,
  createdAt: 1,
  lastActiveAt: 1,
}

function request(message: string): ChatRequest {
  return {
    runId: 'run_1',
    projectId: project.id,
    message,
    history: [],
    userMessageId: 'user_1',
    assistantMessageId: 'assistant_1',
  }
}

async function collect(
  message: string,
  signal = new AbortController().signal,
): Promise<ChatEvent[]> {
  const events: ChatEvent[] = []
  for await (const event of mockAgentRun(request(message), project, signal)) {
    events.push(event)
  }
  return events
}

describe('mockAgentRun', () => {
  it('starts with a status and ends with done plus usage', async () => {
    const events = await collect('hello')
    expect(events.length).toBeGreaterThan(1)
    expect(events[0]).toMatchObject({ type: 'status' })
    const last = events[events.length - 1]
    expect(last).toMatchObject({ type: 'done' })
    if (last?.type === 'done') {
      expect(last.usage?.inputTokens).toBeGreaterThan(0)
      expect(last.usage?.outputTokens).toBeGreaterThan(0)
    }
  })

  it('streams text in several deltas that rejoin into a reply', async () => {
    const events = await collect('hello')
    const deltas = events.filter((event) => event.type === 'text')
    expect(deltas.length).toBeGreaterThan(3)
    const text = deltas
      .map((event) => (event.type === 'text' ? event.delta : ''))
      .join('')
    expect(text).toContain('Rig')
    expect(text).toContain(project.name)
  })

  it('emits a tool call for a deploy question', async () => {
    const events = await collect('please deploy the new release')
    const types = events.map((event) => event.type)
    expect(types).toContain('tool')
    expect(types.indexOf('tool')).toBeLessThan(types.indexOf('done'))
  })

  it(
    'stays deterministic for the same input',
    async () => {
      const first = await collect('status?')
      const second = await collect('status?')
      expect(first.map((event) => event.type)).toEqual(
        second.map((event) => event.type),
      )
    },
    20_000,
  )

  it('stops when the signal is aborted', async () => {
    const controller = new AbortController()
    const iterator = mockAgentRun(
      request('hello'),
      project,
      controller.signal,
    )[Symbol.asyncIterator]()
    await iterator.next()
    controller.abort()
    await expect(iterator.next()).rejects.toThrow(/Abort/i)
  })
})
