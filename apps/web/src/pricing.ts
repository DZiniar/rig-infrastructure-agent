/**
 * Pricing shown on the public landing page.
 *
 * Mock data for the client pitch: prices and limits are illustrative and are
 * not backed by a billing integration yet.
 */

export type Billing = 'monthly' | 'yearly'

export type Plan = {
  id: string
  name: string
  tagline: string
  /** Price per seat per month, `null` for custom pricing. */
  monthly: number | null
  yearly: number | null
  featured: boolean
  cta: string
  features: string[]
}

export type PlanFeature = {
  label: string
  values: [string, string, string]
}

export const YEARLY_DISCOUNT = 17

export const PLANS: Plan[] = [
  {
    id: 'starter',
    name: 'Starter',
    tagline: 'One engineer, one project, no card required.',
    monthly: 0,
    yearly: 0,
    featured: false,
    cta: 'Start for free',
    features: [
      '1 project, 1 environment',
      'Desktop app and web portal',
      'Local agent runtime',
      '7 days of run history',
      'Community support',
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    tagline: 'For a team that runs the agent on real projects every day.',
    monthly: 29,
    yearly: 24,
    featured: true,
    cta: 'Start 14-day trial',
    features: [
      'Unlimited projects and environments',
      'Live agent runs with token usage',
      'Unlimited run history',
      'Approvals before changes',
      'Admin console',
      'Email support',
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    tagline: 'For platform teams with their own security and audit rules.',
    monthly: null,
    yearly: null,
    featured: false,
    cta: 'Talk to sales',
    features: [
      'Everything in Pro',
      'Dedicated agent runtime',
      'Audit log and approvals policy',
      'SSO and role-based access',
      'Self-hosted deployment',
      'Priority support with an SLA',
    ],
  },
]

/** Same row order as `PLANS`: Starter, Pro, Enterprise. */
export const PLAN_FEATURES: PlanFeature[] = [
  { label: 'Projects', values: ['1', 'Unlimited', 'Unlimited'] },
  { label: 'Agent runtime', values: ['Local mock', 'Live', 'Live, dedicated'] },
  { label: 'Run history', values: ['7 days', 'Unlimited', 'Unlimited + export'] },
  { label: 'Approvals before changes', values: ['—', 'Included', 'Policy per tool risk'] },
  { label: 'Admin console', values: ['—', 'Included', 'Included'] },
  { label: 'Audit log', values: ['—', '—', 'Included'] },
  { label: 'SSO and roles', values: ['—', '—', 'Included'] },
  { label: 'Support', values: ['Community', 'Email', 'Priority, with SLA'] },
]

export function formatPrice(plan: Plan, billing: Billing): string {
  const price = billing === 'yearly' ? plan.yearly : plan.monthly
  if (price === null) return 'Custom'
  if (price === 0) return '$0'
  return `$${price}`
}
