import type {
  DiagramEdge,
  DiagramKind,
  DiagramNode,
  DiagramSpec,
} from '@rig/shared'

/**
 * Geometry for the diagrams the agent draws.
 *
 * The agent only sends nodes and arrows. Everything a reader sees — ranks,
 * spacing, arrow paths, label positions and the viewBox — is computed here, so
 * a diagram looks the same in chat and on the Diagrams page and never depends
 * on the order the model happened to list its nodes in.
 */

const PADDING = 26
const NODE_GAP = 24
const LAYER_GAP = 56
const MIN_NODE_WIDTH = 124
const MAX_NODE_WIDTH = 196
const MIN_CANVAS_WIDTH = 560
const LABEL_CHAR_WIDTH = 5.5
const LABEL_MAX_CHARS = 30

export type LayoutNode = {
  id: string
  label: string
  kind: DiagramNode['kind']
  detail?: string
  fields?: string[]
  methods?: string[]
  x: number
  y: number
  width: number
  height: number
  layer: number
}

export type LayoutEdge = {
  from: string
  to: string
  label?: string
  dashed: boolean
  path: string
  labelX: number
  labelY: number
  labelWidth: number
}

export type GraphLayout = {
  width: number
  height: number
  nodes: LayoutNode[]
  edges: LayoutEdge[]
}

export type SequenceParticipant = {
  id: string
  label: string
  kind: DiagramNode['kind']
  x: number
  width: number
}

export type SequenceMessage = {
  from: string
  to: string
  label?: string
  dashed: boolean
  y: number
  fromX: number
  toX: number
  self: boolean
  labelX: number
  labelY: number
  labelWidth: number
}

export type SequenceLayout = {
  width: number
  height: number
  participants: SequenceParticipant[]
  messages: SequenceMessage[]
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

/** Shorten text to the widest run that still fits `maxChars`. */
export function fitText(text: string, maxChars: number): string {
  const trimmed = text.trim()
  const limit = Math.max(4, Math.floor(maxChars))
  if (trimmed.length <= limit) return trimmed
  return `${trimmed.slice(0, limit - 1).trimEnd()}…`
}

function textWidth(text: string, charWidth = 6.6): number {
  return text.length * charWidth
}

function nodeWidth(node: DiagramNode, kind: DiagramKind): number {
  if (kind === 'class') {
    const widestLine = Math.max(
      textWidth(node.label, 7),
      ...(node.fields ?? []).map((line) => textWidth(line, 5.9)),
      ...(node.methods ?? []).map((line) => textWidth(line, 5.9)),
      0,
    )
    return clamp(widestLine + 30, MIN_NODE_WIDTH, MAX_NODE_WIDTH)
  }
  const labelWidth = textWidth(node.label, 7)
  const detailWidth = node.detail ? textWidth(node.detail, 5.9) : 0
  return clamp(
    Math.max(labelWidth, detailWidth) + 32,
    MIN_NODE_WIDTH,
    MAX_NODE_WIDTH,
  )
}

function nodeHeight(node: DiagramNode, kind: DiagramKind): number {
  if (kind === 'class') {
    const fields = node.fields?.length ?? 0
    const methods = node.methods?.length ?? 0
    return 34 + fields * 15 + (methods > 0 ? 6 + methods * 15 : 0) + 6
  }
  return node.detail ? 58 : 48
}

/**
 * Rank the nodes in reading order: every arrow points from a lower rank to a
 * higher one. Cycles are broken by ignoring the edges that close a loop, so a
 * dependency cycle still lays out instead of growing without bound.
 */
function rankNodes(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
): { ranks: number[]; layerCount: number } {
  const indexById = new Map(nodes.map((node, index) => [node.id, index]))
  const outgoing = new Map<number, number[]>()
  const valid = edges
    .map((edge) => {
      const from = indexById.get(edge.from)
      const to = indexById.get(edge.to)
      if (from === undefined || to === undefined || from === to) return null
      return { from, to, key: `${edge.from}\u0000${edge.to}` }
    })
    .filter((edge): edge is { from: number; to: number; key: string } =>
      Boolean(edge),
    )

  for (const edge of valid) {
    const list = outgoing.get(edge.from) ?? []
    list.push(edge.to)
    outgoing.set(edge.from, list)
  }

  // Depth-first search: an edge back to a node still on the stack closes a
  // loop and is left out of the ranking graph.
  const state = new Array<number>(nodes.length).fill(0)
  const back = new Set<string>()
  const idByIndex = nodes.map((node) => node.id)
  const visit = (start: number) => {
    const stack: Array<{ node: number; next: number }> = [{ node: start, next: 0 }]
    state[start] = 1
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]
      if (!frame) break
      const children = outgoing.get(frame.node) ?? []
      if (frame.next >= children.length) {
        state[frame.node] = 2
        stack.pop()
        continue
      }
      const child = children[frame.next]
      frame.next += 1
      if (child === undefined) continue
      if (state[child] === 1) {
        back.add(`${idByIndex[frame.node]}\u0000${idByIndex[child]}`)
      } else if (state[child] === 0) {
        state[child] = 1
        stack.push({ node: child, next: 0 })
      }
    }
  }
  for (let index = 0; index < nodes.length; index += 1) {
    if (state[index] === 0) visit(index)
  }

  const dag = valid.filter((edge) => !back.has(edge.key))
  // Shortest-path layering keeps the diagram compact: a node sits as close to
  // the sources as its arrows allow, instead of being pushed down by the
  // longest chain that reaches it.
  const dagChildren = new Map<number, number[]>()
  const indegree = new Array<number>(nodes.length).fill(0)
  for (const edge of dag) {
    const list = dagChildren.get(edge.from) ?? []
    list.push(edge.to)
    dagChildren.set(edge.from, list)
    indegree[edge.to] = (indegree[edge.to] ?? 0) + 1
  }
  const ranks = new Array<number>(nodes.length).fill(Number.POSITIVE_INFINITY)
  const queue: number[] = []
  for (let index = 0; index < nodes.length; index += 1) {
    if ((indegree[index] ?? 0) === 0) {
      ranks[index] = 0
      queue.push(index)
    }
  }
  for (let head = 0; head < queue.length; head += 1) {
    const nodeIndex = queue[head]
    if (nodeIndex === undefined) continue
    for (const child of dagChildren.get(nodeIndex) ?? []) {
      ranks[child] = Math.min(
        ranks[child] ?? Number.POSITIVE_INFINITY,
        (ranks[nodeIndex] ?? 0) + 1,
      )
      indegree[child] = (indegree[child] ?? 0) - 1
      if ((indegree[child] ?? 0) === 0) queue.push(child)
    }
  }
  for (let index = 0; index < ranks.length; index += 1) {
    if (!Number.isFinite(ranks[index])) ranks[index] = 0
  }

  const layerCount = Math.max(1, ...ranks.map((rank) => rank + 1))
  return { ranks, layerCount }
}

/** Order each layer to keep related nodes near each other. */
function orderLayers(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
  ranks: number[],
  layerCount: number,
): number[][] {
  const layers: number[][] = Array.from({ length: layerCount }, () => [])
  nodes.forEach((_, index) => {
    layers[ranks[index] ?? 0]?.push(index)
  })
  const position = new Array<number>(nodes.length).fill(0)
  layers.forEach((layer) => {
    layer.forEach((nodeIndex, index) => {
      position[nodeIndex] = index
    })
  })

  const neighbours = (
    nodeIndex: number,
    layer: number,
    direction: 'previous' | 'next',
  ) => {
    const id = nodes[nodeIndex]?.id
    if (!id) return [] as number[]
    return edges.flatMap((edge) => {
      const otherId =
        direction === 'previous'
          ? edge.to === id
            ? edge.from
            : null
          : edge.from === id
            ? edge.to
            : null
      if (!otherId) return []
      const other = nodes.findIndex((node) => node.id === otherId)
      if (other < 0 || (ranks[other] ?? 0) !== layer) return []
      return [other]
    })
  }

  for (let pass = 0; pass < 4; pass += 1) {
    const downward = pass % 2 === 0
    const layerIndices = Array.from({ length: layerCount }, (_, index) => index)
    if (!downward) layerIndices.reverse()
    for (const layer of layerIndices) {
      const adjacent = downward ? layer - 1 : layer + 1
      if (adjacent < 0 || adjacent >= layerCount) continue
      const entries = layers[layer] ?? []
      const before = new Map(entries.map((nodeIndex) => [nodeIndex, position[nodeIndex] ?? 0]))
      entries.sort((left, right) => {
        const barycentre = (nodeIndex: number) => {
          const relations = neighbours(
            nodeIndex,
            adjacent,
            downward ? 'previous' : 'next',
          )
          if (relations.length === 0) return position[nodeIndex] ?? 0
          return (
            relations.reduce(
              (sum, other) => sum + (position[other] ?? 0),
              0,
            ) / relations.length
          )
        }
        const difference = barycentre(left) - barycentre(right)
        if (difference !== 0) return difference
        return (before.get(left) ?? 0) - (before.get(right) ?? 0)
      })
      entries.forEach((nodeIndex, index) => {
        position[nodeIndex] = index
      })
    }
  }
  return layers
}

function edgeLabelText(label: string | undefined): string | undefined {
  if (!label?.trim()) return undefined
  return fitText(label, LABEL_MAX_CHARS)
}

function labelGeometry(
  label: string,
  x: number,
  y: number,
  width: number,
  canvasWidth: number,
) {
  const labelWidth = Math.min(width, textWidth(label, LABEL_CHAR_WIDTH) + 12)
  const half = Math.max(labelWidth, 16) / 2
  return {
    labelX: clamp(x, half + 6, Math.max(half + 6, canvasWidth - half - 6)),
    labelY: y,
    labelWidth,
  }
}

function cubicPoint(
  start: { x: number; y: number },
  first: { x: number; y: number },
  second: { x: number; y: number },
  end: { x: number; y: number },
  time: number,
) {
  const inverse = 1 - time
  return {
    x:
      inverse ** 3 * start.x +
      3 * inverse ** 2 * time * first.x +
      3 * inverse * time ** 2 * second.x +
      time ** 3 * end.x,
    y:
      inverse ** 3 * start.y +
      3 * inverse ** 2 * time * first.y +
      3 * inverse * time ** 2 * second.y +
      time ** 3 * end.y,
  }
}

/** Lay out flow and class diagrams as layers of boxes joined by curves. */
export function layoutGraph(diagram: DiagramSpec): GraphLayout {
  const { nodes, edges, kind } = diagram
  if (nodes.length === 0) {
    return { width: MIN_CANVAS_WIDTH, height: 120, nodes: [], edges: [] }
  }

  const { ranks, layerCount } = rankNodes(nodes, edges)
  const layers = orderLayers(nodes, edges, ranks, layerCount)

  const sizes = nodes.map((node) => ({
    width: nodeWidth(node, kind),
    height: nodeHeight(node, kind),
  }))
  const layerHeights = layers.map((layer) =>
    Math.max(0, ...layer.map((index) => sizes[index]?.height ?? 0)),
  )
  const layerWidths = layers.map(
    (layer) =>
      layer.reduce((sum, index) => sum + (sizes[index]?.width ?? 0), 0) +
      Math.max(0, layer.length - 1) * NODE_GAP,
  )
  const contentWidth = Math.max(0, ...layerWidths)
  const width = Math.max(MIN_CANVAS_WIDTH, contentWidth + PADDING * 2)

  const layerY: number[] = []
  let cursor = PADDING
  layers.forEach((_, layer) => {
    layerY[layer] = cursor
    cursor += (layerHeights[layer] ?? 0) + LAYER_GAP
  })
  const height =
    cursor - (layers.length > 0 ? LAYER_GAP : 0) + PADDING

  const layoutNodes: LayoutNode[] = []
  const byId = new Map<string, LayoutNode>()
  layers.forEach((layer, layerIndex) => {
    let x = (width - (layerWidths[layerIndex] ?? 0)) / 2
    for (const nodeIndex of layer) {
      const node = nodes[nodeIndex]
      const size = sizes[nodeIndex]
      if (!node || !size) continue
      const placed: LayoutNode = {
        id: node.id,
        label: node.label,
        kind: node.kind,
        detail: node.detail,
        fields: node.fields,
        methods: node.methods,
        x,
        y: layerY[layerIndex] ?? PADDING,
        width: size.width,
        height: size.height,
        layer: layerIndex,
      }
      layoutNodes.push(placed)
      byId.set(node.id, placed)
      x += size.width + NODE_GAP
    }
  })

  const layoutEdges: LayoutEdge[] = []
  edges.forEach((edge) => {
    const source = byId.get(edge.from)
    const target = byId.get(edge.to)
    if (!source || !target) return
    const dashed = edge.style === 'dashed'
    const label = edgeLabelText(edge.label)
    const labelWidth = label ? textWidth(label, LABEL_CHAR_WIDTH) + 12 : 0

    if (source.id === target.id) {
      const right = source.x + source.width
      const middle = source.y + source.height / 2
      const path = `M${right} ${middle - 6} C${right + 36} ${middle - 38}, ${right + 36} ${middle + 30}, ${right} ${middle + 6}`
      const position = labelGeometry(label ?? '', right + 26, middle - 2, labelWidth, width)
      layoutEdges.push({
        from: edge.from,
        to: edge.to,
        label,
        dashed,
        path,
        ...position,
      })
      return
    }

    if (source.layer === target.layer) {
      const leftToRight = source.x < target.x
      const start = {
        x: leftToRight ? source.x + source.width : source.x,
        y: source.y + source.height / 2,
      }
      const end = {
        x: leftToRight ? target.x : target.x + target.width,
        y: target.y + target.height / 2,
      }
      const bend = Math.max(42, Math.abs(end.x - start.x) * 0.35)
      const direction = leftToRight ? 1 : -1
      const first = { x: start.x + bend * direction, y: start.y }
      const second = { x: end.x - bend * direction, y: end.y }
      const middle = cubicPoint(start, first, second, end, 0.5)
      const position = labelGeometry(
        label ?? '',
        middle.x,
        middle.y - 9,
        labelWidth,
        width,
      )
      layoutEdges.push({
        from: edge.from,
        to: edge.to,
        label,
        dashed,
        path: `M${start.x} ${start.y} C${first.x} ${first.y}, ${second.x} ${second.y}, ${end.x} ${end.y}`,
        ...position,
      })
      return
    }

    const downward = target.layer > source.layer
    const start = downward
      ? { x: source.x + source.width / 2, y: source.y + source.height }
      : { x: source.x + source.width / 2, y: source.y }
    const end = downward
      ? { x: target.x + target.width / 2, y: target.y }
      : { x: target.x + target.width / 2, y: target.y + target.height }
    const distance = Math.abs(end.y - start.y)
    const lift = Math.max(28, distance * 0.42)
    const first = { x: start.x, y: start.y + (downward ? lift : -lift) }
    const second = { x: end.x, y: end.y + (downward ? -lift : lift) }
    const middle = cubicPoint(start, first, second, end, 0.5)
    const position = labelGeometry(
      label ?? '',
      middle.x,
      middle.y - 7,
      labelWidth,
      width,
    )
    layoutEdges.push({
      from: edge.from,
      to: edge.to,
      label,
      dashed,
      path: `M${start.x} ${start.y} C${first.x} ${first.y}, ${second.x} ${second.y}, ${end.x} ${end.y}`,
      ...position,
    })
  })

  return { width, height, nodes: layoutNodes, edges: layoutEdges }
}

/** Lay out a sequence diagram: participants across the top, messages down. */
export function layoutSequence(diagram: DiagramSpec): SequenceLayout {
  const { nodes, edges } = diagram
  const widthById = new Map<string, number>()
  nodes.forEach((node) => {
    const label = fitText(node.label, 20)
    widthById.set(
      node.id,
      clamp(textWidth(label, 7.2) + 30, 88, 148),
    )
  })
  const totalNodeWidth = nodes.reduce(
    (sum, node) => sum + (widthById.get(node.id) ?? 0),
    0,
  )
  const maximumWidth = Math.max(
    MIN_CANVAS_WIDTH,
    totalNodeWidth + Math.max(0, nodes.length - 1) * 22 + PADDING * 2,
  )
  const slotWidth =
    nodes.length > 0
      ? (maximumWidth - PADDING * 2) / nodes.length
      : maximumWidth

  const participants: SequenceParticipant[] = nodes.map((node, index) => ({
    id: node.id,
    label: fitText(node.label, 20),
    kind: node.kind,
    width: widthById.get(node.id) ?? 88,
    x: PADDING + slotWidth * (index + 0.5),
  }))

  const headerHeight = 42
  const rowHeight = 42
  const selfRowHeight = 56
  const footerHeight = 30
  const messages: SequenceMessage[] = []
  let cursor = headerHeight + 34
  edges.forEach((edge) => {
    const source = participants.find((node) => node.id === edge.from)
    const target = participants.find((node) => node.id === edge.to)
    if (!source || !target) return
    const self = source.id === target.id
    const label = edgeLabelText(edge.label)
    const labelWidth = label ? textWidth(label, LABEL_CHAR_WIDTH) + 12 : 0
    const y = cursor
    cursor += self ? selfRowHeight : rowHeight
    messages.push({
      from: edge.from,
      to: edge.to,
      label,
      dashed: edge.style === 'dashed',
      y,
      fromX: source.x,
      toX: target.x,
      self,
      labelX: self
        ? Math.min(source.x + 40, maximumWidth - labelWidth - 10)
        : (source.x + target.x) / 2,
      labelY: y - 8,
      labelWidth,
    })
  })

  const height =
    Math.max(
      headerHeight + 34 + rowHeight,
      cursor + 18,
    ) + footerHeight + 18

  return { width: maximumWidth, height, participants, messages }
}

/** One sentence for the SVG `aria-label`, built from labels, not ids. */
export function describeDiagram(diagram: DiagramSpec): string {
  if (diagram.description?.trim()) return diagram.description.trim()
  const labelById = new Map(diagram.nodes.map((node) => [node.id, node.label]))
  const nodes = diagram.nodes.map((node) => node.label).join(', ')
  const edges = diagram.edges
    .map((edge) => {
      const from = labelById.get(edge.from) ?? edge.from
      const to = labelById.get(edge.to) ?? edge.to
      return edge.label ? `${from} to ${to} (${edge.label})` : `${from} to ${to}`
    })
    .join('; ')
  const connections = edges ? ` Arrows: ${edges}.` : ''
  return `${diagram.kind} diagram titled "${diagram.title}" with ${diagram.nodes.length} nodes: ${nodes}.${connections}`
}
