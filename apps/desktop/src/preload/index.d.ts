import type { RigApi } from '@rig/shared'

declare global {
  interface Window {
    rig: RigApi
  }
}

export {}
