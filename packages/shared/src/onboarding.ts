import type { OnboardingFileStatus } from './types'

/**
 * Files Rig looks for before the first chat. They give the agent a stable
 * picture of the project: what it is, how to run it and what to keep out of git.
 * The desktop checks the chosen folder and offers to create what is missing.
 */
export const onboardingFiles: Array<Omit<OnboardingFileStatus, 'exists'>> = [
  {
    name: 'agent.md',
    label: 'Agent guide',
    description: 'Stack, commands and rules the agent reads first.',
  },
  {
    name: 'README.md',
    label: 'Readme',
    description: 'What the project is and how a person starts it.',
  },
  {
    name: '.env.example',
    label: 'Env template',
    description: 'Every variable the app needs, with placeholder values.',
  },
  {
    name: '.gitignore',
    label: 'Git ignore',
    description: 'Keeps secrets, dependencies and build output out of git.',
  },
]
