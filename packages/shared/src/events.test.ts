import { describe, expect, it } from 'vitest'
import { parseChatEventChunk, parseChatEventLine } from './events'

describe('parseChatEventLine', () => {
  it('parses each known event type', () => {
    expect(parseChatEventLine('{"type":"text","delta":"hi"}')).toEqual({
      type: 'text',
      delta: 'hi',
    })
    expect(parseChatEventLine('{"type":"status","status":"planning"}')).toEqual({
      type: 'status',
      status: 'planning',
    })
    expect(parseChatEventLine('{"type":"done"}')).toEqual({ type: 'done' })
    expect(
      parseChatEventLine(
        '{"type":"tool_output","name":"run_command","stream":"stdout","delta":"ok"}',
      ),
    ).toEqual({
      type: 'tool_output',
      name: 'run_command',
      stream: 'stdout',
      delta: 'ok',
    })
    expect(
      parseChatEventLine(
        '{"type":"artifact","artifact":{"id":"a1","runId":"r1","kind":"command_output","title":"git status","content":"ok","truncated":false,"createdAt":1}}',
      ),
    ).toMatchObject({ type: 'artifact', artifact: { id: 'a1' } })
    expect(
      parseChatEventLine(
        '{"type":"approval","approval":{"id":"a1","runId":"r1","tool":"write_file","risk":"write","summary":"write_file a.txt","args":{},"expiresAt":1}}',
      ),
    ).toMatchObject({ type: 'approval', approval: { id: 'a1', risk: 'write' } })
    expect(
      parseChatEventLine(
        '{"type":"approval_result","result":{"id":"a1","decision":"allow","scope":"once"}}',
      ),
    ).toMatchObject({
      type: 'approval_result',
      result: { id: 'a1', decision: 'allow' },
    })
    expect(
      parseChatEventLine(
        '{"type":"chart","chart":{"title":"Spend","unit":"USD","kind":"bar","points":[{"label":"compute","value":412.8}]}}',
      ),
    ).toMatchObject({
      type: 'chart',
      chart: { title: 'Spend', kind: 'bar' },
    })
    for (const kind of ['area', 'pie']) {
      expect(
        parseChatEventLine(
          `{"type":"chart","chart":{"title":"Spend","unit":"USD","kind":"${kind}","points":[{"label":"compute","value":412.8}]}}`,
        ),
      ).toMatchObject({ type: 'chart', chart: { kind } })
    }
    expect(
      parseChatEventLine(
        '{"type":"stats","stats":{"items":[{"label":"Availability","value":"99.98%","hint":"Last 30 days"}]}}',
      ),
    ).toMatchObject({
      type: 'stats',
      stats: { items: [{ label: 'Availability', value: '99.98%' }] },
    })
    expect(
      parseChatEventLine(
        '{"type":"diagram","diagram":{"id":"d-request","title":"Request flow","kind":"flow","nodes":[{"id":"client","label":"Client","kind":"actor"},{"id":"api","label":"API"}],"edges":[{"from":"client","to":"api","label":"HTTPS"}]}}',
      ),
    ).toMatchObject({
      type: 'diagram',
      diagram: { title: 'Request flow', kind: 'flow' },
    })
  })

  it('drops chart events without a usable spec', () => {
    expect(
      parseChatEventLine(
        '{"type":"chart","chart":{"title":"","unit":"USD","kind":"bar","points":[{"label":"a","value":1}]}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"chart","chart":{"title":"Spend","unit":"USD","kind":"radar","points":[{"label":"a","value":1}]}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"chart","chart":{"title":"Spend","unit":"USD","kind":"bar","points":[]}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"chart","chart":{"title":"Spend","unit":"USD","kind":"bar","points":[{"label":"a","value":"1"}]}}',
      ),
    ).toBeNull()
  })

  it('drops metric tiles without a usable shape', () => {
    expect(parseChatEventLine('{"type":"stats"}')).toBeNull()
    expect(
      parseChatEventLine('{"type":"stats","stats":{"items":[]}}'),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"stats","stats":{"items":[{"label":"","value":"1"}]}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"stats","stats":{"items":[{"label":"Nodes","value":12}]}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"stats","stats":{"items":[{"label":"Nodes","value":"12","trend":"sideways"}]}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        `{"type":"stats","stats":{"items":${JSON.stringify(
          Array.from({ length: 9 }, (_, index) => ({
            label: `Item ${index}`,
            value: String(index),
          })),
        )}}}`,
      ),
    ).toBeNull()
  })

  it('keeps a node observability service name', () => {
    const event = parseChatEventLine(
      '{"type":"diagram","diagram":{"id":"d-api","title":"API","kind":"flow","nodes":[{"id":"api","label":"API","service":"checkout-api"}],"edges":[]}}',
    )
    expect(event).toMatchObject({
      type: 'diagram',
      diagram: { nodes: [{ service: 'checkout-api' }] },
    })
    expect(
      parseChatEventLine(
        '{"type":"diagram","diagram":{"id":"d-api","title":"API","kind":"flow","nodes":[{"id":"api","label":"API","service":"  "}],"edges":[]}}',
      ),
    ).toBeNull()
  })

  it('keeps node descriptions and service facts', () => {
    const event = parseChatEventLine(
      '{"type":"diagram","diagram":{"id":"d-api","title":"API","kind":"flow","nodes":[{"id":"api","label":"API","description":"Validates carts and creates orders.","details":[{"label":"Runtime","value":"Node 22"},{"label":"Port","value":"8080"}]}],"edges":[]}}',
    )
    expect(event).toMatchObject({
      type: 'diagram',
      diagram: {
        nodes: [
          {
            description: 'Validates carts and creates orders.',
            details: [
              { label: 'Runtime', value: 'Node 22' },
              { label: 'Port', value: '8080' },
            ],
          },
        ],
      },
    })
  })

  it('drops diagrams with broken node facts', () => {
    const base =
      '{"type":"diagram","diagram":{"title":"API","kind":"flow","nodes":['
    expect(
      parseChatEventLine(
        `${base}{"id":"a","label":"A","description":"   "}],"edges":[]}}`,
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        `${base}{"id":"a","label":"A","description":"${'x'.repeat(601)}"}],"edges":[]}}`,
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        `${base}{"id":"a","label":"A","details":[{"label":"Port","value":""}]}],"edges":[]}}`,
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        `${base}{"id":"a","label":"A","details":[${Array.from(
          { length: 9 },
          (_, index) => `{"label":"Fact ${index}","value":"v"}`,
        ).join(',')}]}],"edges":[]}}`,
      ),
    ).toBeNull()
  })

  it('drops diagrams without a usable graph', () => {
    expect(parseChatEventLine('{"type":"diagram"}')).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"diagram","diagram":{"title":"Flow","kind":"flow","nodes":[],"edges":[]}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"diagram","diagram":{"title":"Flow","kind":"flow","nodes":[{"id":"a","label":"A"},{"id":"a","label":"B"}],"edges":[]}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"diagram","diagram":{"title":"Flow","kind":"flow","nodes":[{"id":"a","label":"A"}],"edges":[{"from":"a","to":"missing"}]}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"diagram","diagram":{"title":"Flow","kind":"flow","nodes":[{"id":"a","label":""}],"edges":[]}}',
      ),
    ).toBeNull()
  })

  it('keeps a permission request on an approval event', () => {
    const event = parseChatEventLine(
      '{"type":"approval","approval":{"id":"a1","runId":"r1","tool":"request_permission","risk":"write","summary":"Allow workspace writes","args":{},"permission":{"capability":"write"},"expiresAt":1}}',
    )
    expect(event).toMatchObject({
      type: 'approval',
      approval: { permission: { capability: 'write' } },
    })
    expect(
      parseChatEventLine(
        '{"type":"approval","approval":{"id":"a1","runId":"r1","tool":"request_permission","risk":"write","summary":"x","args":{},"permission":{"capability":"root"},"expiresAt":1}}',
      ),
    ).toBeNull()
  })

  it('drops approval events without a usable shape', () => {
    expect(
      parseChatEventLine(
        '{"type":"approval","approval":{"id":"a1","runId":"r1","tool":"x","risk":"nope","summary":"x","expiresAt":1}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"approval","approval":{"runId":"r1","tool":"x","risk":"write","summary":"x","expiresAt":1}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"approval_result","result":{"decision":"allow"}}',
      ),
    ).toBeNull()
    expect(
      parseChatEventLine(
        '{"type":"approval_result","result":{"id":"a1","decision":"maybe"}}',
      ),
    ).toBeNull()
  })

  it('ignores empty lines, whitespace and unknown types', () => {
    expect(parseChatEventLine('')).toBeNull()
    expect(parseChatEventLine('   \t ')).toBeNull()
    expect(parseChatEventLine('{"type":"telemetry","x":1}')).toBeNull()
  })

  it('ignores malformed JSON and non-object payloads', () => {
    expect(parseChatEventLine('not json')).toBeNull()
    expect(parseChatEventLine('{"type":')).toBeNull()
    expect(parseChatEventLine('"text"')).toBeNull()
    expect(parseChatEventLine('[1,2,3]')).toBeNull()
    expect(parseChatEventLine('null')).toBeNull()
  })
})

describe('observability events', () => {
  const spec = {
    id: 'obs-api',
    title: 'checkout-api',
    generatedAt: 1,
    range: { from: 1, to: 2 },
    source: 'loki',
    panels: [
      {
        id: 'requests',
        title: 'Requests',
        unit: 'rpm',
        kind: 'line',
        series: [{ name: 'api', points: [{ t: 1, v: 10 }] }],
      },
    ],
    logs: [
      {
        timestamp: 1,
        level: 'error',
        service: 'checkout-api',
        message: 'upstream timeout',
        labels: { host: 'api-1' },
      },
    ],
    alerts: [{ level: 'warn', title: 'slow', at: 1 }],
  }

  it('accepts a valid dashboard snapshot', () => {
    expect(
      parseChatEventLine(
        JSON.stringify({ type: 'observability', observability: spec }),
      ),
    ).toMatchObject({ type: 'observability', observability: { id: 'obs-api' } })
  })

  it('drops snapshots with an unusable range or panel', () => {
    const cases = [
      { ...spec, range: { from: 2, to: 2 } },
      { ...spec, panels: [] },
      { ...spec, panels: [{ ...spec.panels[0]!, kind: 'pie' }] },
      { ...spec, logs: [{ ...spec.logs[0]!, level: 'trace' }] },
      { ...spec, source: 'nagios' },
      { ...spec, id: 'Bad Id!' },
    ]
    for (const value of cases) {
      expect(
        parseChatEventLine(
          JSON.stringify({ type: 'observability', observability: value }),
        ),
      ).toBeNull()
    }
  })

  it('drops points that go back in time', () => {
    const value = {
      ...spec,
      panels: [
        {
          ...spec.panels[0]!,
          series: [{ name: 'api', points: [{ t: 2, v: 1 }, { t: 1, v: 2 }] }],
        },
      ],
    }
    expect(
      parseChatEventLine(
        JSON.stringify({ type: 'observability', observability: value }),
      ),
    ).toBeNull()
  })
})

describe('parseChatEventChunk', () => {
  it('returns complete lines and keeps the remainder', () => {
    const buffer = '{"type":"text","delta":"a"}\n{"type":"text","delta":"b"}\n{"type":"done"'
    const { events, rest } = parseChatEventChunk(buffer)
    expect(events).toHaveLength(2)
    expect(rest).toBe('{"type":"done"')
  })

  it('drops invalid lines without losing the valid ones', () => {
    const { events, rest } = parseChatEventChunk(
      'garbage\n{"type":"done"}\n',
    )
    expect(events).toEqual([{ type: 'done' }])
    expect(rest).toBe('')
  })

  it('handles a chunk without a newline', () => {
    const { events, rest } = parseChatEventChunk('{"type":"status"')
    expect(events).toHaveLength(0)
    expect(rest).toBe('{"type":"status"')
  })
})
