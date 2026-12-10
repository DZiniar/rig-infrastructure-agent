import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findAgentDirectory,
  resolveSidecarConfig,
  restartDelay,
} from './agent-sidecar'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('resolveSidecarConfig', () => {
  it('spawns a local sidecar on the default port when no URL is set', () => {
    expect(resolveSidecarConfig({})).toEqual({
      enabled: true,
      url: 'http://127.0.0.1:8788',
      host: '127.0.0.1',
      port: 8788,
    })
  })

  it('spawns when the URL points at loopback', () => {
    expect(
      resolveSidecarConfig({ AGENT_SERVICE_URL: 'http://localhost:9000/' }),
    ).toEqual({
      enabled: true,
      url: 'http://localhost:9000',
      host: '127.0.0.1',
      port: 9000,
    })
  })

  it('leaves a non-loopback service alone', () => {
    const config = resolveSidecarConfig({
      AGENT_SERVICE_URL: 'https://agent.example.com',
    })

    expect(config.enabled).toBe(false)
    expect(config.port).toBe(443)
  })

  it('does not spawn on an unparsable URL', () => {
    expect(resolveSidecarConfig({ AGENT_SERVICE_URL: 'not a url' }).enabled).toBe(
      false,
    )
  })
})

describe('restartDelay', () => {
  it('backs off and caps', () => {
    expect([0, 1, 2, 3, 4, 9].map(restartDelay)).toEqual([
      1_000, 2_000, 5_000, 10_000, 15_000, 15_000,
    ])
  })

  it('treats negative attempts as the first delay', () => {
    expect(restartDelay(-1)).toBe(1_000)
  })
})

describe('findAgentDirectory', () => {
  it('finds the package from the repository root and apps/desktop', () => {
    vi.stubEnv('RIG_AGENT_DIR', '')
    const expected = join(process.cwd(), 'apps', 'agent')

    expect(findAgentDirectory(process.cwd())).toBe(expected)
    expect(findAgentDirectory(join(process.cwd(), 'apps', 'desktop'))).toBe(
      expected,
    )
  })

  it('returns null outside the repository', () => {
    vi.stubEnv('RIG_AGENT_DIR', '')
    expect(findAgentDirectory('/nonexistent-rig-sidecar-test')).toBeNull()
  })
})
