/** The chat model the person picked, kept on this device. */

const STORAGE_KEY = 'rig-model'

export function getModelPreference(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

export function setModelPreference(model: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, model)
  } catch {
    // A blocked storage should not stop the switch from applying this session.
  }
}

/**
 * The model to use for the next run: the stored pick while the agent still
 * allows it, otherwise the deployment default, then the first allowed model.
 */
export function pickModel(
  stored: string | null,
  info: { model?: string; models?: string[] } | null,
): string | null {
  const models = info?.models ?? []
  if (stored && (models.length === 0 || models.includes(stored))) return stored
  if (info?.model && (models.length === 0 || models.includes(info.model))) {
    return info.model
  }
  return models[0] ?? info?.model ?? null
}
