import { describe, expect, it } from 'vitest'

import {
  chatCommands,
  chatCommandsHelp,
  matchingChatCommands,
  resolveChatCommand,
} from './chat-commands'

describe('matchingChatCommands', () => {
  it('lists every command for a bare slash', () => {
    expect(matchingChatCommands('/')).toHaveLength(chatCommands.length)
  })

  it('filters by prefix without case sensitivity', () => {
    expect(matchingChatCommands('/COP').map((command) => command.name)).toEqual(
      ['copy'],
    )
    expect(
      matchingChatCommands('/CO').map((command) => command.name),
    ).toEqual(['compact', 'copy'])
    expect(matchingChatCommands('/CO').map((command) => command.name)).toEqual([
      'copy',
    ])
  })

  it('ignores text after whitespace', () => {
    expect(matchingChatCommands('/clear everything')).toEqual([])
  })

  it('ignores normal messages', () => {
    expect(matchingChatCommands('hello')).toEqual([])
  })
})

describe('resolveChatCommand', () => {
  it('does not touch a normal message', () => {
    expect(resolveChatCommand('how are you')).toBeNull()
  })

  it('runs an exact command', () => {
    const result = resolveChatCommand('/help')
    expect(result?.type).toBe('run')
    if (result?.type === 'run') expect(result.command.name).toBe('help')
  })

  it('runs the only command matching a prefix', () => {
    const result = resolveChatCommand('/sett')
    expect(result?.type).toBe('run')
    if (result?.type === 'run') expect(result.command.name).toBe('settings')
  })

  it('runs the compact command by its exact name', () => {
    const result = resolveChatCommand('/compact')
    expect(result?.type).toBe('run')
    if (result?.type === 'run') expect(result.command.name).toBe('compact')
  })

  it('reports an unknown command with the trimmed input', () => {
    expect(resolveChatCommand('  /nope  ')).toEqual({
      type: 'unknown',
      input: '/nope',
    })
  })

  it('rejects an ambiguous prefix instead of guessing', () => {
    expect(resolveChatCommand('/o')).toEqual({
      type: 'unknown',
      input: '/o',
    })
  })
})

describe('chatCommandsHelp', () => {
  it('lists every command by name', () => {
    const help = chatCommandsHelp()
    for (const command of chatCommands) {
      expect(help).toContain(`/${command.name} — ${command.description}`)
    }
  })
})
