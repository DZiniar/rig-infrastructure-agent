import { describe, expect, it } from 'vitest'
import type { DiagramSpec } from '@rig/shared'
import {
  describeDiagram,
  fitText,
  layoutGraph,
  layoutSequence,
} from './diagram-layout'

function spec(overrides: Partial<DiagramSpec>): DiagramSpec {
  return {
    id: 'd-test',
    title: 'Test diagram',
    kind: 'flow',
    nodes: [],
    edges: [],
    ...overrides,
  }
}

function overlaps(
  left: { x: number; y: number; width: number; height: number },
  right: { x: number; y: number; width: number; height: number },
) {
  return (
    left.x < right.x + right.width &&
    right.x < left.x + left.width &&
    left.y < right.y + right.height &&
    right.y < left.y + left.height
  )
}

describe('layoutGraph', () => {
  it('ranks nodes from the arrow direction, not the input order', () => {
    const layout = layoutGraph(
      spec({
        nodes: [
          { id: 'db', label: 'Database' },
          { id: 'api', label: 'API' },
          { id: 'web', label: 'Web' },
        ],
        edges: [
          { from: 'web', to: 'api' },
          { from: 'api', to: 'db' },
        ],
      }),
    )
    const layer = (id: string) =>
      layout.nodes.find((node) => node.id === id)?.layer
    expect(layer('web')).toBe(0)
    expect(layer('api')).toBe(1)
    expect(layer('db')).toBe(2)
  })

  it('keeps the graph compact when a short and a long path meet', () => {
    // db is reachable directly from api, so it must not be pushed below the
    // worker by the longer api -> bus -> worker path.
    const layout = layoutGraph(
      spec({
        nodes: [
          { id: 'api', label: 'API' },
          { id: 'db', label: 'Database' },
          { id: 'bus', label: 'Bus' },
          { id: 'worker', label: 'Worker' },
        ],
        edges: [
          { from: 'api', to: 'db' },
          { from: 'api', to: 'bus' },
          { from: 'bus', to: 'worker' },
          { from: 'worker', to: 'db' },
        ],
      }),
    )
    expect(layout.nodes.find((node) => node.id === 'db')?.layer).toBe(1)
  })

  it('lays out a cycle without crashing or overlapping boxes', () => {
    const layout = layoutGraph(
      spec({
        nodes: [
          { id: 'a', label: 'Alpha', kind: 'service' },
          { id: 'b', label: 'Beta', kind: 'database', detail: 'Postgres' },
        ],
        edges: [
          { from: 'a', to: 'b', label: 'write' },
          { from: 'b', to: 'a', label: 'notify', style: 'dashed' },
        ],
      }),
    )
    expect(layout.nodes).toHaveLength(2)
    expect(layout.edges).toHaveLength(2)
    const [a, b] = layout.nodes
    expect(a && b && overlaps(a, b)).toBe(false)
  })

  it('keeps every box and label inside the viewBox', () => {
    const diagram = spec({
      nodes: [
        { id: 'web', label: 'Web app', kind: 'actor' },
        { id: 'api', label: 'Checkout API', kind: 'service', detail: 'payments-svc' },
        { id: 'auth', label: 'Auth service', kind: 'service', detail: 'JWT' },
        { id: 'pay', label: 'Payment gateway', kind: 'service', detail: 'Stripe' },
        { id: 'db', label: 'Orders', kind: 'database', detail: 'Postgres' },
      ],
      edges: [
        { from: 'web', to: 'api', label: 'HTTPS' },
        { from: 'api', to: 'auth', label: 'verify' },
        { from: 'api', to: 'pay', label: 'charge' },
        { from: 'api', to: 'db', label: 'SQL' },
      ],
    })
    const layout = layoutGraph(diagram)
    for (const node of layout.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(0)
      expect(node.y).toBeGreaterThanOrEqual(0)
      expect(node.x + node.width).toBeLessThanOrEqual(layout.width)
      expect(node.y + node.height).toBeLessThanOrEqual(layout.height)
    }
    for (const edge of layout.edges) {
      expect(edge.labelX - edge.labelWidth / 2).toBeGreaterThanOrEqual(0)
      expect(edge.labelX + edge.labelWidth / 2).toBeLessThanOrEqual(
        layout.width,
      )
    }
  })

  it('never overlaps two boxes in the same layer', () => {
    const layout = layoutGraph(
      spec({
        nodes: [
          { id: 'a', label: 'Source' },
          { id: 'b', label: 'One', detail: 'first' },
          { id: 'c', label: 'Two', detail: 'second' },
          { id: 'd', label: 'Three', detail: 'third' },
        ],
        edges: [
          { from: 'a', to: 'b' },
          { from: 'a', to: 'c' },
          { from: 'a', to: 'd' },
        ],
      }),
    )
    for (let left = 0; left < layout.nodes.length; left += 1) {
      for (let right = left + 1; right < layout.nodes.length; right += 1) {
        const first = layout.nodes[left]
        const second = layout.nodes[right]
        if (first && second) expect(overlaps(first, second)).toBe(false)
      }
    }
  })

  it('sizes class boxes to their fields and methods', () => {
    const layout = layoutGraph(
      spec({
        kind: 'class',
        nodes: [
          {
            id: 'order',
            label: 'Order',
            fields: ['- id: UUID', '- total: Money'],
            methods: ['+ submit()', '+ cancel()'],
          },
        ],
      }),
    )
    expect(layout.nodes[0]?.height).toBeGreaterThan(90)
  })

  it('is deterministic', () => {
    const diagram = spec({
      nodes: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' },
        { id: 'c', label: 'C' },
      ],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' },
        { from: 'a', to: 'c' },
      ],
    })
    expect(layoutGraph(diagram)).toEqual(layoutGraph(diagram))
  })

  it('returns a usable empty canvas', () => {
    const layout = layoutGraph(spec({ nodes: [] }))
    expect(layout.nodes).toHaveLength(0)
    expect(layout.width).toBeGreaterThan(0)
    expect(layout.height).toBeGreaterThan(0)
  })
})

describe('layoutSequence', () => {
  const diagram = spec({
    kind: 'sequence',
    nodes: [
      { id: 'user', label: 'Customer', kind: 'actor' },
      { id: 'api', label: 'Checkout API', kind: 'service' },
      { id: 'db', label: 'Postgres', kind: 'database' },
    ],
    edges: [
      { from: 'user', to: 'api', label: 'Submit order' },
      { from: 'api', to: 'db', label: 'Insert' },
      { from: 'api', to: 'api', label: 'retry', style: 'dashed' },
      { from: 'api', to: 'user', label: '201 Created', style: 'dashed' },
    ],
  })

  it('orders messages top to bottom and keeps participants apart', () => {
    const layout = layoutSequence(diagram)
    expect(layout.messages).toHaveLength(4)
    for (let index = 1; index < layout.messages.length; index += 1) {
      expect(layout.messages[index]!.y).toBeGreaterThan(
        layout.messages[index - 1]!.y,
      )
    }
    const xs = layout.participants.map((participant) => participant.x)
    expect(new Set(xs).size).toBe(3)
    for (let index = 1; index < xs.length; index += 1) {
      expect(xs[index]).toBeGreaterThan(xs[index - 1]!)
    }
  })

  it('marks a message that returns to its sender as a self message', () => {
    const layout = layoutSequence(diagram)
    expect(layout.messages.map((message) => message.self)).toEqual([
      false,
      false,
      true,
      false,
    ])
  })

  it('fits the footer and the deepest message in the height', () => {
    const layout = layoutSequence(diagram)
    const deepest = Math.max(...layout.messages.map((message) => message.y))
    expect(layout.height).toBeGreaterThan(deepest + 30)
    expect(layout.width).toBeGreaterThanOrEqual(560)
  })
})

describe('helpers', () => {
  it('shortens long text with an ellipsis', () => {
    expect(fitText('a very long label that will not fit', 12)).toBe(
      'a very long…',
    )
    expect(fitText('short', 12)).toBe('short')
  })

  it('describes a diagram with labels instead of ids', () => {
    const description = describeDiagram(
      spec({
        title: 'Flow',
        nodes: [
          { id: 'a', label: 'Web' },
          { id: 'b', label: 'API' },
        ],
        edges: [{ from: 'a', to: 'b', label: 'HTTPS' }],
      }),
    )
    expect(description).toContain('Web to API (HTTPS)')
    expect(description).not.toContain('from a to b')
  })

  it('prefers an explicit description', () => {
    expect(
      describeDiagram(spec({ title: 'Flow', description: 'Custom words' })),
    ).toBe('Custom words')
  })
})
