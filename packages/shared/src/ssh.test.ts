import { describe, expect, it } from 'vitest'
import { emptySshSession, parseSshInstructions } from './ssh'

describe('parseSshInstructions', () => {
  it('reads a plain ssh command', () => {
    expect(parseSshInstructions('ssh deploy@203.0.113.10')).toEqual({
      host: '203.0.113.10',
      user: 'deploy',
      port: 22,
      workspace: '',
    })
  })

  it('reads a port and a remote workspace from the target', () => {
    expect(
      parseSshInstructions('$ ssh -p 2222 rig@deploy.example.com:/srv/app'),
    ).toEqual({
      host: 'deploy.example.com',
      user: 'rig',
      port: 2222,
      workspace: '/srv/app',
    })
  })

  it('skips options that take a value', () => {
    expect(
      parseSshInstructions(
        'ssh -i ~/.ssh/rig -o StrictHostKeyChecking=yes deploy@host',
      ),
    ).toEqual({ host: 'host', user: 'deploy', port: 22, workspace: '' })
  })

  it('takes the workspace from a notes line when the target has none', () => {
    expect(
      parseSshInstructions(
        'ssh deploy@host\nremote workspace: /srv/app\nmake up',
      ),
    ).toEqual({
      host: 'host',
      user: 'deploy',
      port: 22,
      workspace: '/srv/app',
    })
  })

  it('supports -l and a port written as -p2222', () => {
    expect(parseSshInstructions('ssh -l rig -p2222 host')).toEqual({
      host: 'host',
      user: 'rig',
      port: 2222,
      workspace: '',
    })
  })

  it('does not treat ssh-keyscan or prose as a target', () => {
    expect(parseSshInstructions('ssh-keyscan host >> ~/.ssh/known_hosts')).toBe(
      null,
    )
    expect(parseSshInstructions('We reach it with ssh for deploys.')).toBe(null)
    expect(parseSshInstructions('ssh -o ProxyCommand=none')).toBe(null)
  })

  it('rejects an option-shaped target', () => {
    expect(parseSshInstructions('ssh -oProxyCommand=touch /tmp/x')).toBe(null)
  })
})

describe('emptySshSession', () => {
  it('starts disconnected with a safe default port', () => {
    expect(emptySshSession('prj_1')).toMatchObject({
      projectId: 'prj_1',
      status: 'disconnected',
      port: 22,
      connectedAt: null,
      error: null,
    })
  })
})
