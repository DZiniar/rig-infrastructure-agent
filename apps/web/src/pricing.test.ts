import { describe, expect, it } from 'vitest'
import {
  PLANS,
  PLAN_FEATURES,
  YEARLY_DISCOUNT,
  formatPrice,
  type Plan,
} from './pricing'

const byId = (id: string): Plan => {
  const plan = PLANS.find((candidate) => candidate.id === id)
  if (!plan) throw new Error(`missing plan ${id}`)
  return plan
}

describe('pricing plans', () => {
  it('lists Self-hosted, Hosted and Enterprise in order', () => {
    expect(PLANS.map((plan) => plan.id)).toEqual([
      'self-hosted',
      'hosted',
      'enterprise',
    ])
    expect(PLANS.map((plan) => plan.name)).toEqual([
      'Self-hosted',
      'Hosted',
      'Enterprise',
    ])
  })

  it('marks exactly one plan as featured, with Hosted in early access', () => {
    expect(PLANS.filter((plan) => plan.featured)).toHaveLength(1)
    expect(byId('hosted').featured).toBe(true)
    expect(byId('hosted').earlyAccess).toBe(true)
    expect(byId('self-hosted').earlyAccess).toBeUndefined()
  })

  it('keeps every plan complete enough to render', () => {
    for (const plan of PLANS) {
      expect(plan.tagline).not.toBe('')
      expect(plan.cta).not.toBe('')
      expect(plan.features.length).toBeGreaterThan(0)
    }
  })

  it('keeps the comparison table aligned with the plan order', () => {
    for (const feature of PLAN_FEATURES) {
      expect(feature.values).toHaveLength(PLANS.length)
    }
  })

  it('keeps the yearly Hosted price consistent with the discount', () => {
    const hosted = byId('hosted')
    expect(hosted.monthly).not.toBeNull()
    expect(hosted.yearly).not.toBeNull()
    const fullYear = (hosted.monthly ?? 0) * 12
    const discountedYear = (hosted.yearly ?? 0) * 12
    const discount = Math.round((1 - discountedYear / fullYear) * 100)
    expect(discount).toBe(YEARLY_DISCOUNT)
  })
})

describe('formatPrice', () => {
  it('formats monthly, yearly and custom prices', () => {
    const hosted = byId('hosted')
    expect(formatPrice(hosted, 'monthly')).toBe('$29')
    expect(formatPrice(hosted, 'yearly')).toBe('$24')

    const selfHosted = byId('self-hosted')
    expect(formatPrice(selfHosted, 'monthly')).toBe('$0')
    expect(formatPrice(selfHosted, 'yearly')).toBe('$0')

    const enterprise = byId('enterprise')
    expect(formatPrice(enterprise, 'monthly')).toBe('Custom')
    expect(formatPrice(enterprise, 'yearly')).toBe('Custom')
  })
})
