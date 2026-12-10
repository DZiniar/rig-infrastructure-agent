import type { Project } from './types'

const now = Date.now()

export function seedProjects(): Project[] {
  return [
    {
      id: 'prj_checkout_lab',
      name: 'checkout-lab',
      description:
        'Mock checkout microservices on a test VPS: gateway, catalog, orders, payments, notifications, a log sink and a tiny random-log generator.',
      environment: 'staging',
      health: 'healthy',
      provider: 'Hetzner',
      region: 'fsn1',
      directory: null,
      accessNotes: '',
      onboardingCompletedAt: null,
      createdAt: now - 1000 * 60 * 60 * 24 * 3,
      lastActiveAt: now - 1000 * 60 * 2,
    },
    {
      id: 'prj_payments_prod',
      name: 'payments-prod',
      description: 'Payment gateway, ledger workers and the production AWS account.',
      environment: 'production',
      health: 'healthy',
      provider: 'AWS',
      region: 'eu-central-1',
      directory: null,
      accessNotes: '',
      onboardingCompletedAt: null,
      createdAt: now - 1000 * 60 * 60 * 24 * 42,
      lastActiveAt: now - 1000 * 60 * 12,
    },
    {
      id: 'prj_edge_cluster',
      name: 'edge-cluster',
      description: 'Global edge nodes, DNS failover and TLS termination.',
      environment: 'staging',
      health: 'degraded',
      provider: 'GCP',
      region: 'europe-west4',
      directory: null,
      accessNotes: '',
      onboardingCompletedAt: null,
      createdAt: now - 1000 * 60 * 60 * 24 * 18,
      lastActiveAt: now - 1000 * 60 * 90,
    },
    {
      id: 'prj_data_platform',
      name: 'data-platform',
      description: 'Ingestion pipelines, warehouse jobs and the analytics fleet.',
      environment: 'development',
      health: 'healthy',
      provider: 'Local',
      region: 'kind-rig-dev',
      directory: null,
      accessNotes: '',
      onboardingCompletedAt: null,
      createdAt: now - 1000 * 60 * 60 * 24 * 7,
      lastActiveAt: now - 1000 * 60 * 60 * 26,
    },
  ]
}
