import type { Project } from '@rig/shared'

export type ServiceHealth = 'healthy' | 'degraded' | 'offline'

export type Service = {
  name: string
  namespace: string
  replicas: string
  cpu: number
  memory: number
  health: ServiceHealth
}

/** Static mock infrastructure shared by the Overview and Diagrams pages. */
export const services: Service[] = [
  { name: 'api-gateway', namespace: 'edge', replicas: '6/6', cpu: 42, memory: 61, health: 'healthy' },
  { name: 'control-plane', namespace: 'rig-system', replicas: '3/3', cpu: 28, memory: 44, health: 'healthy' },
  { name: 'workers', namespace: 'jobs', replicas: '11/12', cpu: 71, memory: 78, health: 'degraded' },
  { name: 'postgres', namespace: 'data', replicas: '3/3', cpu: 36, memory: 82, health: 'healthy' },
  { name: 'redis', namespace: 'data', replicas: '2/2', cpu: 12, memory: 29, health: 'healthy' },
  { name: 'edge-cache', namespace: 'edge', replicas: '4/4', cpu: 19, memory: 35, health: 'healthy' },
]

export const healthBadge: Record<
  ServiceHealth,
  { variant: 'success' | 'warning' | 'danger'; label: string }
> = {
  healthy: { variant: 'success', label: 'Healthy' },
  degraded: { variant: 'warning', label: 'Degraded' },
  offline: { variant: 'danger', label: 'Offline' },
}

export const healthDot: Record<Project['health'], string> = {
  healthy: 'bg-ring',
  degraded: 'bg-warn',
  offline: 'bg-destructive',
}

/** Short environment tag for tight surfaces such as the sidebar. */
export const environmentLabel: Record<Project['environment'], string> = {
  development: 'DEV',
  staging: 'STG',
  production: 'PROD',
}

export const capacity = [
  {
    id: 'cpu',
    label: 'CPU',
    value: 54,
    tone: 'accent' as const,
    data: [
      38, 41, 36, 34, 39, 47, 51, 54, 58, 55, 49, 52, 57, 61, 66, 59, 54, 50,
      53, 56, 52, 55, 58, 54,
    ],
  },
  {
    id: 'memory',
    label: 'Memory',
    value: 67,
    tone: 'warn' as const,
    data: [
      52, 54, 55, 53, 56, 59, 63, 66, 69, 67, 64, 66, 70, 73, 71, 68, 66, 64,
      65, 67, 69, 68, 66, 67,
    ],
  },
  {
    id: 'storage',
    label: 'Storage',
    value: 38,
    tone: 'accent' as const,
    data: [
      31, 31, 32, 32, 33, 33, 34, 34, 34, 35, 35, 35, 36, 36, 36, 37, 37, 37,
      37, 38, 38, 38, 38, 38,
    ],
  },
]

export const cost = [
  { label: 'Compute', value: 8240 },
  { label: 'Data', value: 5120 },
  { label: 'Network', value: 3180 },
  { label: 'Other', value: 1872 },
]

export const nodePools = [
  { label: 'general', nodes: 6, vcpu: 48 },
  { label: 'memory', nodes: 4, vcpu: 32 },
  { label: 'burst', nodes: 2, vcpu: 16 },
]
