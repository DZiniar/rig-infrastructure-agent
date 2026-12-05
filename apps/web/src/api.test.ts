import { afterEach, describe, expect, it, vi } from 'vitest'
import { getConfig, getMe, signIn } from './api'

const fetchMock = vi.fn()

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

describe('getConfig', () => {
  it('loads public options with cookies', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ demoAccess: true, agentEnabled: false }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(getConfig()).resolves.toEqual({
      demoAccess: true,
      agentEnabled: false,
    })
    expect(fetchMock).toHaveBeenCalledWith('/api/config', {
      credentials: 'include',
      headers: {},
    })
  })
})

describe('getMe', () => {
  it('treats 401 as a signed-out visitor', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'Not signed in.' }, 401))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getMe()).resolves.toBeNull()
  })

  it('returns the account for a live session', async () => {
    const me = {
      user: { id: 'user_1', name: 'Demo', email: 'demo@rig.dev' },
      session: { id: 'ses_1', expiresAt: '2026-01-01T00:00:00.000Z' },
      isAdmin: false,
    }
    fetchMock.mockResolvedValue(jsonResponse(me))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getMe()).resolves.toEqual(me)
  })

  it('reports other failures with a readable message', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 500))
    vi.stubGlobal('fetch', fetchMock)

    await expect(getMe()).rejects.toThrow('Could not check the session.')
  })
})

describe('request errors', () => {
  it('uses the API error or message field', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ error: 'Invalid credentials.' }, 400),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(signIn('demo@rig.dev', 'wrong')).rejects.toThrow(
      'Invalid credentials.',
    )
  })

  it('falls back to the status for a non-JSON error', async () => {
    fetchMock.mockResolvedValueOnce(new Response('nope', { status: 502 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(signIn('demo@rig.dev', 'secret')).rejects.toThrow(
      'Request failed (502)',
    )
  })

  it('posts JSON and keeps cookies for sign-in', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ token: 'ok' }))
    vi.stubGlobal('fetch', fetchMock)

    await signIn('demo@rig.dev', 'rig-demo-2026')

    expect(fetchMock).toHaveBeenCalledWith('/api/auth/sign-in/email', {
      method: 'POST',
      body: JSON.stringify({
        email: 'demo@rig.dev',
        password: 'rig-demo-2026',
      }),
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
    })
  })
})
