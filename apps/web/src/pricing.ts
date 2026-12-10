/**
 * Plans shown on the public landing page.
 *
 * The self-hosted plan is the MIT repository. Hosted and Enterprise are early
 * access: there is no billing integration yet, so their calls to action lead to
 * sign-up or GitHub rather than checkout.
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
  /** A featured plan that is not generally available yet. */
  earlyAccess?: boolean
  cta: string
  /** When set, the call to action is a link instead of the sign-up flow. */
  href?: string
  features: string[]
}

export type PlanFeature = {
  label: string
  values: [string, string, string]
}

export const YEARLY_DISCOUNT = 17

export const PLANS: Plan[] = [
  {
    id: 'self-hosted',
    name: 'Self-hosted',
    tagline: 'The MIT core. Run the whole stack on your own machine.',
    monthly: 0,
    yearly: 0,
    featured: false,
    cta: 'Get the source',
    href: 'https://github.com/DZiniar/rig-infrastructure-agent',
    features: [
      'Desktop app and web portal',
      'Agent runtime with approval-gated tools',
      'Bring your own model key',
      'SQLite on your own disk',
      'Docker Compose or local dev',
      'Community support',
    ],
  },
  {
    id: 'hosted',
    name: 'Hosted',
    tagline: 'A managed workspace for a team that would rather not run the box.',
    monthly: 29,
    yearly: 24,
    featured: true,
    earlyAccess: true,
    cta: 'Join early access',
    features: [
      'Everything in Self-hosted',
      'Managed agent runs and usage',
      'Unlimited projects and run history',
      'Admin console and audit log',
      'Email support',
    ],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    tagline: 'Private deployment with your identity, audit and support rules.',
    monthly: null,
    yearly: null,
    featured: false,
    earlyAccess: true,
    cta: 'Open an issue',
    href: 'https://github.com/DZiniar/rig-infrastructure-agent/issues/new',
    features: [
      'Everything in Hosted',
      'Self-hosted in your network',
      'SSO and roles (planned)',
      'Audit export',
      'Priority support',
    ],
  },
]

/** Same row order as `PLANS`: Self-hosted, Hosted, Enterprise. */
export const PLAN_FEATURES: PlanFeature[] = [
  { label: 'Where it runs', values: ['Your machine', 'Managed by us', 'Your network'] },
  { label: 'Model key', values: ['Yours', 'Managed', 'Yours or managed'] },
  { label: 'Projects', values: ['Unlimited', 'Unlimited', 'Unlimited'] },
  { label: 'Run history', values: ['Your SQLite', 'Managed', 'Managed + export'] },
  { label: 'Read-only tools', values: ['Included', 'Included', 'Included'] },
  { label: 'Admin console', values: ['Included', 'Included', 'Included'] },
  { label: 'SSO and roles', values: ['—', '—', 'Planned'] },
  { label: 'Support', values: ['Community', 'Email', 'Priority'] },
]

export function formatPrice(plan: Plan, billing: Billing): string {
  const price = billing === 'yearly' ? plan.yearly : plan.monthly
  if (price === null) return 'Custom'
  if (price === 0) return '$0'
  return `$${price}`
}
