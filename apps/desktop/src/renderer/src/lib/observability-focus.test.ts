import { describe, expect, it } from 'vitest'
import { matchObservabilityService } from './observability-focus'

describe('matchObservabilityService', () => {
  const services = ['checkout-api', 'orders-db', 'web-1']

  it('prefers an exact case-insensitive name', () => {
    expect(matchObservabilityService('Checkout-API', services)).toBe(
      'checkout-api',
    )
  })

  it('matches a label against a punctuation-insensitive name', () => {
    expect(matchObservabilityService('checkout api', services)).toBe(
      'checkout-api',
    )
  })

  it('accepts a single unambiguous substring', () => {
    expect(matchObservabilityService('orders', services)).toBe('orders-db')
  })

  it('refuses an ambiguous substring', () => {
    expect(
      matchObservabilityService('a', ['checkout-api', 'orders-api']),
    ).toBeNull()
  })

  it('returns null when nothing matches', () => {
    expect(matchObservabilityService('billing', services)).toBeNull()
    expect(matchObservabilityService('   ', services)).toBeNull()
  })
})
