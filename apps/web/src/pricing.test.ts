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
  it('lists Starter, Pro and Enterprise in order', () => {
    expect(PLANS.map((plan) => plan.id)).toEqual([
      'starter',
      'pro',
      'enterprise',
    ])
    expect(PLANS.map((plan) => plan.name)).toEqual([
      'Starter',
      'Pro',
      'Enterprise',
    ])
  })

  it('marks exactly one plan as featured', () => {
    expect(PLANS.filter((plan) => plan.featured)).toHaveLength(1)
    expect(byId('pro').featured).toBe(true)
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

  it('keeps the yearly Pro price consistent with the discount', () => {
    const pro = byId('pro')
    expect(pro.monthly).not.toBeNull()
    expect(pro.yearly).not.toBeNull()
    const fullYear = (pro.monthly ?? 0) * 12
    const discountedYear = (pro.yearly ?? 0) * 12
    const discount = Math.round((1 - discountedYear / fullYear) * 100)
    expect(discount).toBe(YEARLY_DISCOUNT)
  })
})

describe('formatPrice', () => {
  it('formats monthly, yearly and custom prices', () => {
    const pro = byId('pro')
    expect(formatPrice(pro, 'monthly')).toBe('$29')
    expect(formatPrice(pro, 'yearly')).toBe('$24')

    const starter = byId('starter')
    expect(formatPrice(starter, 'monthly')).toBe('$0')
    expect(formatPrice(starter, 'yearly')).toBe('$0')

    const enterprise = byId('enterprise')
    expect(formatPrice(enterprise, 'monthly')).toBe('Custom')
    expect(formatPrice(enterprise, 'yearly')).toBe('Custom')
  })
})
