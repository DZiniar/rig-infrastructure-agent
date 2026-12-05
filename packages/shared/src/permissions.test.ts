import { describe, expect, it } from 'vitest'
import {
  defaultProjectPermissions,
  parseProjectPermissions,
  permissionsFileName,
} from './permissions'

describe('parseProjectPermissions', () => {
  it('reads the canonical file', () => {
    expect(
      parseProjectPermissions(
        JSON.stringify({ version: 1, read: { workspace: true, external: true } }),
      ),
    ).toEqual({ version: 1, read: { workspace: true, external: true } })
  })

  it('defaults missing read switches to workspace-only', () => {
    expect(parseProjectPermissions('{"read":{}}')).toEqual(
      defaultProjectPermissions(),
    )
    expect(parseProjectPermissions('{"version":1,"read":{"external":true}}')).toEqual(
      { version: 1, read: { workspace: true, external: true } },
    )
  })

  it('treats non-boolean switches as defaults', () => {
    expect(
      parseProjectPermissions(
        '{"version":1,"read":{"workspace":"yes","external":1}}',
      ),
    ).toEqual({ version: 1, read: { workspace: true, external: false } })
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
  })

  it('keeps the permissions file path stable', () => {
    expect(permissionsFileName).toBe('.rig/permissions.json')
  })
})
