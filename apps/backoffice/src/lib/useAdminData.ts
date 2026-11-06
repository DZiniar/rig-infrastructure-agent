import { useEffect, useState } from 'react'

/** Fetches an admin endpoint and keeps the last error for the page banner. */
export function useAdminData<T>(path: string, refreshKey: number) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)

    fetch(path, { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as {
            error?: string
          } | null
          throw new Error(body?.error ?? `Request failed (${response.status})`)
        }
        return (await response.json()) as T
      })
      .then((payload) => {
        if (active) setData(payload)
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : 'Request failed')
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [path, refreshKey])

  return { data, error, loading }
}
