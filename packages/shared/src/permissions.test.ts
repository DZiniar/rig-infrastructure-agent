import { describe, expect, it } from 'vitest'
import {
  defaultProjectPermissions,
  normalizeCommand,
  parseProjectPermissions,
  permissionsFileName,
} from './permissions'

describe('parseProjectPermissions', () => {
  it('reads the canonical file', () => {
    expect(
      parseProjectPermissions(
        JSON.stringify({
          version: 1,
          read: { workspace: true, external: true },
          write: { workspace: true },
          exec: { enabled: true, commands: ['git', 'docker'] },
          approvals: { read: 'auto', write: 'ask', destructive: 'ask' },
        }),
      ),
    ).toEqual({
      version: 1,
      read: { workspace: true, external: true },
      write: { workspace: true },
      exec: { enabled: true, commands: ['git', 'docker'] },
      approvals: { read: 'auto', write: 'ask', destructive: 'ask' },
    })
  })

  it('defaults missing switches to the safe values', () => {
    expect(parseProjectPermissions('{"read":{}}')).toEqual(
      defaultProjectPermissions(),
    )
    expect(parseProjectPermissions('{"version":1,"read":{"external":true}}')).toEqual(
      {
        ...defaultProjectPermissions(),
        read: { workspace: true, external: true },
      },
    )
  })

  it('treats non-boolean switches as defaults', () => {
    expect(
      parseProjectPermissions(
        '{"version":1,"read":{"workspace":"yes","external":1},"write":{"workspace":"yes"},"exec":{"enabled":"yes"}}',
      ),
    ).toEqual(defaultProjectPermissions())
  })

  it('rejects invalid JSON', () => {
    expect(() => parseProjectPermissions('{')).toThrow(/not valid JSON/)
  })

  it('rejects non-object payloads', () => {
    expect(() => parseProjectPermissions('[]')).toThrow(/JSON object/)
    expect(() => parseProjectPermissions('null')).toThrow(/JSON object/)
    expect(() => parseProjectPermissions('"read"')).toThrow(/JSON object/)
  })

  it('rejects an unknown version', () => {
    expect(() =>
      parseProjectPermissions('{"version":2,"read":{}}'),
    ).toThrow(/version/)
  })

  it('rejects a missing read block', () => {
    expect(() => parseProjectPermissions('{"version":1}')).toThrow(/read/)
    expect(() => parseProjectPermissions('{"read":[]}')).toThrow(/read/)
  })

  it('never grants external reads from a broken file', () => {
    const fallback = defaultProjectPermissions()
    expect(fallback.read.external).toBe(false)
    expect(fallback.write.workspace).toBe(false)
    expect(fallback.exec.enabled).toBe(false)
  })

  it('keeps the permissions file path stable', () => {
    expect(permissionsFileName).toBe('.rig/permissions.json')
  })
})

describe('command allowlist', () => {
  it('keeps bare binary names only', () => {
    expect(normalizeCommand('git')).toBe('git')
    expect(normalizeCommand(' docker ')).toBe('docker')
    expect(normalizeCommand('/usr/bin/git')).toBeNull()
    expect(normalizeCommand('./git')).toBeNull()
    expect(normalizeCommand('git status')).toBeNull()
    expect(normalizeCommand('git;rm')).toBeNull()
    expect(normalizeCommand('')).toBeNull()
  })

  it('refuses shells, sudo and process wrappers', () => {
    for (const name of ['sh', 'bash', 'sudo', 'env', 'xargs', 'powershell']) {
      expect(normalizeCommand(name)).toBeNull()
    }
  })

  it('deduplicates and caps the list', () => {
    const parsed = parseProjectPermissions(
      JSON.stringify({
        read: {},
        exec: {
          enabled: true,
          commands: ['git', 'git', 'docker', '../../evil', 42],
        },
      }),
    )
    expect(parsed.exec.commands).toEqual(['git', 'docker'])
  })

  it('keeps commands visible while exec is disabled', () => {
    const parsed = parseProjectPermissions(
      '{"read":{},"exec":{"enabled":false,"commands":["git"]}}',
    )
    expect(parsed.exec).toEqual({ enabled: false, commands: ['git'] })
  })

  it('never auto-approves destructive tools', () => {
    const parsed = parseProjectPermissions(
      '{"read":{},"approvals":{"read":"auto","write":"auto","destructive":"auto"}}',
    )
    expect(parsed.approvals).toEqual({
      read: 'auto',
      write: 'auto',
      destructive: 'ask',
    })
  })

  it('falls back per risk for malformed approval values', () => {
    const parsed = parseProjectPermissions(
      '{"read":{},"approvals":{"read":"nope","write":"ask"}}',
    )
    expect(parsed.approvals).toEqual({
      read: 'auto',
      write: 'ask',
      destructive: 'ask',
    })
  })

  it('ignores a non-array command list', () => {
    const parsed = parseProjectPermissions(
      '{"read":{},"exec":{"enabled":true,"commands":"git"}}',
    )
    expect(parsed.exec).toEqual({ enabled: true, commands: [] })
  })
})
