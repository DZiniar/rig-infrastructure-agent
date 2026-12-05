import { describe, expect, it } from 'vitest'
import { seedProjects } from './projects'

describe('seedProjects', () => {
  it('seeds the checkout-lab demo first', () => {
    const projects = seedProjects()
    expect(projects[0]).toMatchObject({
      id: 'prj_checkout_lab',
      name: 'checkout-lab',
      environment: 'staging',
      provider: 'Hetzner',
    })
  })

  it('returns a fresh list every call', () => {
    const first = seedProjects()
    first[0]!.name = 'changed'
    expect(seedProjects()[0]?.name).toBe('checkout-lab')
  })

  it('keeps every seeded project renderable', () => {
    for (const project of seedProjects()) {
      expect(project.id).not.toBe('')
      expect(project.name).not.toBe('')
      expect(project.description).not.toBe('')
      expect(project.lastActiveAt).toBeGreaterThan(0)
      expect(project.lastActiveAt).toBeLessThanOrEqual(Date.now())
    }
  })
})
