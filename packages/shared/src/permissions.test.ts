import { describe, expect, it } from 'vitest'
import {
  applyPermissionRequest,
  defaultProjectPermissions,
  isSshConfigured,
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
          ssh: {
            enabled: true,
            host: 'deploy.example.com',
            port: 2222,
            user: 'rig',
            workspace: '/srv/app',
            identityFile: '~/.ssh/rig',
            knownHosts: '/home/rig/.ssh/known_hosts',
            write: true,
            exec: true,
          },
          infra: { enabled: true, docker: true },
          approvals: { read: 'auto', write: 'ask', destructive: 'ask' },
        }),
      ),
    ).toEqual({
      version: 1,
      read: { workspace: true, external: true },
      write: { workspace: true },
      exec: { enabled: true, commands: ['git', 'docker'] },
      ssh: {
        enabled: true,
        host: 'deploy.example.com',
        port: 2222,
        user: 'rig',
        workspace: '/srv/app',
        identityFile: '~/.ssh/rig',
        knownHosts: '/home/rig/.ssh/known_hosts',
        write: true,
        exec: true,
      },
      infra: { enabled: true, docker: true },
      observability: {
        enabled: false,
        loki: { url: '', orgId: '' },
        prometheus: { url: '' },
      },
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

  it('requires the infra switch before Docker state is allowed', () => {
    const fallback = defaultProjectPermissions()
    expect(fallback.infra).toEqual({ enabled: false, docker: false })

    const dockerOnly = parseProjectPermissions(
      '{"version":1,"read":{},"infra":{"docker":true}}',
    )
    expect(dockerOnly.infra).toEqual({ enabled: false, docker: false })

    const both = parseProjectPermissions(
      '{"version":1,"read":{},"infra":{"enabled":true,"docker":true}}',
    )
    expect(both.infra).toEqual({ enabled: true, docker: true })
  })

  it('parses observability endpoints and drops unsafe URLs', () => {
    const config = parseProjectPermissions(
      JSON.stringify({
        version: 1,
        read: {},
        observability: {
          enabled: true,
          loki: { url: 'https://logs.example.com/', orgId: 'team' },
          prometheus: { url: 'https://prom.example.com' },
        },
      }),
    )
    expect(config.observability).toEqual({
      enabled: true,
      loki: { url: 'https://logs.example.com', orgId: 'team' },
      prometheus: { url: 'https://prom.example.com' },
    })

    const unsafe = parseProjectPermissions(
      JSON.stringify({
        version: 1,
        read: {},
        observability: {
          enabled: true,
          loki: { url: 'http://user:pass@host:3100/loki' },
          prometheus: { url: 'ftp://host:9090' },
        },
      }),
    )
    expect(unsafe.observability).toEqual({
      enabled: true,
      loki: { url: '', orgId: '' },
      prometheus: { url: '' },
    })
    expect(unsafe.observability.enabled).toBe(true)
  })
})

describe('applyPermissionRequest', () => {
  it('enables one switch without changing the others', () => {
    const config = defaultProjectPermissions()
    const next = applyPermissionRequest(config, { capability: 'write' })
    expect(next.write.workspace).toBe(true)
    expect(config.write.workspace).toBe(false)
    expect(next.exec).toEqual(config.exec)
  })

  it('adds normalized commands for exec', () => {
    const next = applyPermissionRequest(defaultProjectPermissions(), {
      capability: 'exec',
      commands: ['git', 'git', '/usr/bin/rm', 'sudo', 'docker'],
    })
    expect(next.exec).toEqual({ enabled: true, commands: ['git', 'sudo', 'docker'] })
  })

  it('refuses exec without a usable command', () => {
    expect(() =>
      applyPermissionRequest(defaultProjectPermissions(), {
        capability: 'exec',
        commands: ['bash'],
      }),
    ).toThrow(/command name/)
  })

  it('requires a complete SSH target', () => {
    expect(() =>
      applyPermissionRequest(defaultProjectPermissions(), {
        capability: 'ssh_write',
      }),
    ).toThrow(/SSH target/)
  })

  it('accepts an SSH target proposed by the agent', () => {
    const next = applyPermissionRequest(defaultProjectPermissions(), {
      capability: 'ssh',
      ssh: {
        host: 'vps.example.com',
        port: 2222,
        user: 'deploy',
        workspace: '/srv/app',
        identityFile: '~/.ssh/rig',
      },
    })
    expect(next.ssh).toMatchObject({
      enabled: true,
      host: 'vps.example.com',
      port: 2222,
      user: 'deploy',
      workspace: '/srv/app',
      identityFile: '~/.ssh/rig',
    })
  })

  it('drops unsafe fields from a proposed SSH target', () => {
    expect(() =>
      applyPermissionRequest(defaultProjectPermissions(), {
        capability: 'ssh',
        ssh: {
          host: 'vps;reboot',
          user: 'deploy',
          workspace: 'relative/path',
        },
      }),
    ).toThrow(/SSH target/)
  })

  it('enables Docker only together with host inventory', () => {
    const next = applyPermissionRequest(defaultProjectPermissions(), {
      capability: 'docker',
    })
    expect(next.infra).toEqual({ enabled: true, docker: true })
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

  it('refuses shells and process wrappers', () => {
    for (const name of ['sh', 'bash', 'env', 'xargs', 'powershell']) {
      expect(normalizeCommand(name)).toBeNull()
    }
  })

  it('keeps sudo so remote commands can use it', () => {
    expect(normalizeCommand('sudo')).toBe('sudo')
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

describe('ssh target', () => {
  it('is off by default', () => {
    expect(defaultProjectPermissions().ssh.enabled).toBe(false)
    expect(defaultProjectPermissions().ssh.port).toBe(22)
  })

  it('keeps a complete target', () => {
    const parsed = parseProjectPermissions(
      JSON.stringify({
        read: {},
        ssh: {
          enabled: true,
          host: 'deploy.example.com',
          port: 2222,
          user: 'rig',
          workspace: '/srv/app',
          identityFile: '~/.ssh/rig',
          knownHosts: '/home/rig/.ssh/known_hosts',
          write: true,
          exec: true,
        },
      }),
    )
    expect(parsed.ssh).toEqual({
      enabled: true,
      host: 'deploy.example.com',
      port: 2222,
      user: 'rig',
      workspace: '/srv/app',
      identityFile: '~/.ssh/rig',
      knownHosts: '/home/rig/.ssh/known_hosts',
      write: true,
      exec: true,
    })
  })

  it('drops unsafe hosts, users, paths and ports', () => {
    const parsed = parseProjectPermissions(
      JSON.stringify({
        read: {},
        ssh: {
          enabled: true,
          host: 'user@host -oProxyCommand=x',
          port: 70000,
          user: 'rig;rm',
          workspace: 'relative/path',
          identityFile: 'id_ed25519',
          knownHosts: 'known_hosts\nProxyCommand=x',
          write: 'yes',
          exec: 1,
        },
      }),
    )
    expect(parsed.ssh).toEqual({
      enabled: true,
      host: '',
      port: 22,
      user: '',
      workspace: '',
      identityFile: '',
      knownHosts: '',
      write: false,
      exec: false,
    })
  })

  it('reports whether a target can be used', () => {
    const ssh = { ...defaultProjectPermissions().ssh, enabled: true }
    expect(isSshConfigured(ssh)).toBe(false)
    expect(
      isSshConfigured({
        ...ssh,
        host: 'deploy.example.com',
        user: 'rig',
        workspace: '/srv/app',
      }),
    ).toBe(true)
  })
})
