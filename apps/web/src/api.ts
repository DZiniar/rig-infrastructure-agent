import type { Me, Project, RuntimeConfig } from './types'

/** Small fetch wrapper: cookies are the session, errors surface as messages. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...init?.headers,
    },
  })

  if (!response.ok) {
    let message = `Request failed (${response.status})`
    try {
      const body = (await response.json()) as {
        error?: string
        message?: string
      }
      message = body.error ?? body.message ?? message
    } catch {
      // Keep the status-based message for non-JSON errors.
    }
    throw new Error(message)
  }

  return (await response.json()) as T
}

export async function getMe(): Promise<Me | null> {
  const response = await fetch('/api/me', { credentials: 'include' })
  if (response.status === 401) return null
  if (!response.ok) throw new Error('Could not check the session.')
  return (await response.json()) as Me
}

export function getConfig(): Promise<RuntimeConfig> {
  return request<RuntimeConfig>('/api/config')
}

export function getProjects(): Promise<{ projects: Project[] }> {
  return request<{ projects: Project[] }>('/api/projects')
}

export async function signIn(email: string, password: string): Promise<void> {
  await request('/api/auth/sign-in/email', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  })
}

export async function signUp(
  name: string,
  email: string,
  password: string,
): Promise<void> {
  await request('/api/auth/sign-up/email', {
    method: 'POST',
    body: JSON.stringify({ name, email, password }),
  })
}

export async function signOut(): Promise<void> {
  await request('/api/auth/sign-out', {
    method: 'POST',
    body: JSON.stringify({}),
  })
}
