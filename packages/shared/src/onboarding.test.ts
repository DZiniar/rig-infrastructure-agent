import { describe, expect, it } from 'vitest'
import { onboardingFiles } from './onboarding'

describe('onboardingFiles', () => {
  it('asks for the four context files once, in order', () => {
    expect(onboardingFiles.map((file) => file.name)).toEqual([
      'agent.md',
      'README.md',
      '.env.example',
      '.gitignore',
    ])
    expect(new Set(onboardingFiles.map((file) => file.name)).size).toBe(4)
  })

  it('gives every file a label and a description for the dialog', () => {
    for (const file of onboardingFiles) {
      expect(file.label.trim()).not.toBe('')
      expect(file.description.trim()).not.toBe('')
    }
  })
})
