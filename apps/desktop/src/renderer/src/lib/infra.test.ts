import { describe, expect, it } from 'vitest'
import { environmentLabel } from './infra'

describe('environmentLabel', () => {
  it('uses a short tag per environment', () => {
    expect(environmentLabel).toEqual({
      development: 'DEV',
      staging: 'STG',
      production: 'PROD',
    })
  })
})
