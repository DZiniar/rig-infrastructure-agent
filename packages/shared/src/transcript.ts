import type { ChatEvent, TranscriptBlock } from './types'

/**
 * Fold one chat event into the ordered assistant transcript.
 *
 * The renderer and the desktop main process both rebuild the transcript from
 * the same event stream, so what the user saw live is exactly what a reopened
 * thread shows. Events that only affect tool state (`tool_output`, approvals,
 * status) leave the block list alone; text deltas extend the trailing text
 * block and every new tool call, artifact, chart or diagram is appended in
 * arrival order.
 */
export function appendTranscriptEvent(
  blocks: TranscriptBlock[],
  event: ChatEvent,
): TranscriptBlock[] {
  switch (event.type) {
    case 'text': {
      if (!event.delta) return blocks
      const last = blocks[blocks.length - 1]
      if (last?.kind === 'text') {
        return [
          ...blocks.slice(0, -1),
          { kind: 'text', text: last.text + event.delta },
        ]
      }
      return [...blocks, { kind: 'text', text: event.delta }]
    }
    case 'tool': {
      const exists = blocks.some(
        (block) => block.kind === 'tool' && block.toolId === event.tool.id,
      )
      if (exists) return blocks
      return [...blocks, { kind: 'tool', toolId: event.tool.id }]
    }
    case 'artifact':
      return [...blocks, { kind: 'artifact', artifact: event.artifact }]
    case 'chart':
      return [...blocks, { kind: 'chart', chart: event.chart }]
    case 'stats':
      return [...blocks, { kind: 'stats', stats: event.stats }]
    case 'diagram':
      return [...blocks, { kind: 'diagram', diagram: event.diagram }]
    case 'observability':
      return [
        ...blocks,
        { kind: 'observability', observability: event.observability },
      ]
    case 'error':
      return [
        ...blocks,
        { kind: 'text', text: `> **Runtime error:** ${event.message}` },
      ]
    default:
      return blocks
  }
}
