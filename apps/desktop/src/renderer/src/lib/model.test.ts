import { describe, expect, it } from 'vitest'
import { pickModel } from './model'

const appInfo = {
  model: 'beam-contributor',
  models: ['beam-contributor', 'hy4-flash'],
}

describe('pickModel', () => {
  it('keeps a stored model the deployment still allows', () => {
    expect(pickModel('hy4-flash', appInfo)).toBe('hy4-flash')
  })

  it('falls back to the default when the stored model is gone', () => {
    expect(pickModel('removed-model', appInfo)).toBe('beam-contributor')
  })

  it('uses the default when nothing is stored', () => {
    expect(pickModel(null, appInfo)).toBe('beam-contributor')
  })

  it('falls back to the first allowed model when the default is missing', () => {
    expect(pickModel(null, { models: ['hy4-flash'] })).toBe('hy4-flash')
  })

  it('keeps the stored pick against an older agent without a list', () => {
    expect(pickModel('hy4-flash', { model: 'beam-contributor' })).toBe(
      'hy4-flash',
    )
  })

  it('returns null when no model is known', () => {
    expect(pickModel(null, null)).toBeNull()
  })
})
