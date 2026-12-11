import { describe, expect, it } from 'vitest'
import { appendTranscriptEvent } from './transcript'
import type {
  ChartSpec,
  ChatEvent,
  DiagramSpec,
  StatsSpec,
  TranscriptBlock,
} from './types'

const chart: ChartSpec = {
  title: 'Spend',
  unit: 'USD',
  kind: 'bar',
  points: [{ label: 'compute', value: 412.8 }],
}

const stats: StatsSpec = {
  items: [{ label: 'Availability', value: '99.98%', hint: 'Last 30 days' }],
}

const diagram: DiagramSpec = {
  id: 'd-request-flow',
  title: 'Request flow',
  kind: 'flow',
  nodes: [
    { id: 'client', label: 'Client', kind: 'actor' },
    { id: 'api', label: 'API', kind: 'service' },
  ],
  edges: [{ from: 'client', to: 'api', label: 'HTTPS' }],
}

function fold(events: ChatEvent[]): TranscriptBlock[] {
  return events.reduce(appendTranscriptEvent, [] as TranscriptBlock[])
}

describe('appendTranscriptEvent', () => {
  it('keeps prose and tool calls in the order the agent produced them', () => {
    const blocks = fold([
      { type: 'status', status: 'planning' },
      { type: 'text', delta: 'Reading ' },
      { type: 'text', delta: 'the folder.' },
      {
        type: 'tool',
        tool: {
          id: 'tool_1',
          name: 'list_directory',
          detail: '.',
          state: 'running',
        },
      },
      { type: 'tool_output', name: 'list_directory', stream: 'stdout', delta: 'ok' },
      {
        type: 'tool',
        tool: {
          id: 'tool_1',
          name: 'list_directory',
          detail: 'done',
          state: 'done',
        },
      },
      { type: 'text', delta: 'Now checking ' },
      { type: 'text', delta: 'ports.' },
      {
        type: 'tool',
        tool: {
          id: 'tool_2',
          name: 'infra_ports',
          detail: 'host',
          state: 'running',
        },
      },
      { type: 'done' },
    ])

    expect(blocks).toEqual([
      { kind: 'text', text: 'Reading the folder.' },
      { kind: 'tool', toolId: 'tool_1' },
      { kind: 'text', text: 'Now checking ports.' },
      { kind: 'tool', toolId: 'tool_2' },
    ])
  })

  it('appends one tool block per call even when its state is updated', () => {
    const blocks = fold([
      {
        type: 'tool',
        tool: { id: 'tool_1', name: 'read_file', detail: 'a', state: 'running' },
      },
      {
        type: 'tool',
        tool: { id: 'tool_1', name: 'read_file', detail: 'done', state: 'done' },
      },
    ])

    expect(blocks).toEqual([{ kind: 'tool', toolId: 'tool_1' }])
  })

  it('interleaves artifacts and charts where they were emitted', () => {
    const blocks = fold([
      { type: 'text', delta: 'Before.' },
      {
        type: 'artifact',
        artifact: {
          id: 'art_1',
          runId: 'run_1',
          kind: 'plan',
          title: 'Plan',
          content: 'steps',
          truncated: false,
          createdAt: 1,
        },
      },
      { type: 'chart', chart },
      { type: 'stats', stats },
      { type: 'diagram', diagram },
      { type: 'text', delta: 'After.' },
    ])

    expect(blocks).toEqual([
      { kind: 'text', text: 'Before.' },
      { kind: 'artifact', artifact: expect.objectContaining({ id: 'art_1' }) },
      { kind: 'chart', chart },
      { kind: 'stats', stats },
      { kind: 'diagram', diagram },
      { kind: 'text', text: 'After.' },
    ])
  })

  it('turns a runtime error into the closing text block', () => {
    const blocks = fold([
      { type: 'text', delta: 'Partial' },
      { type: 'error', message: 'The run failed.' },
    ])

    expect(blocks).toEqual([
      { kind: 'text', text: 'Partial' },
      { kind: 'text', text: '> **Runtime error:** The run failed.' },
    ])
  })

  it('ignores events that never change the transcript', () => {
    const before: TranscriptBlock[] = [{ kind: 'text', text: 'hi' }]
    expect(
      appendTranscriptEvent(before, { type: 'status', status: 'thinking' }),
    ).toBe(before)
    expect(
      appendTranscriptEvent(before, { type: 'text', delta: '' }),
    ).toBe(before)
  })
})
