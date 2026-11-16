import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { PLAN_FEATURES, PLANS, YEARLY_DISCOUNT, formatPrice, type Billing } from '../pricing'

type Props = {
  onGetStarted: () => void
  onSignIn: () => void
}

type IconName =
  | 'arrow'
  | 'check'
  | 'chart'
  | 'folder'
  | 'history'
  | 'monitor'
  | 'play'
  | 'shield'

const ICONS: Record<IconName, ReactNode> = {
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  chart: <path d="M4 4v16h16M8 16v-5M12 16V8M16 16v-3" />,
  folder: (
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  ),
  history: (
    <>
      <path d="M3.5 5v5h5" />
      <path d="M4.6 13a8 8 0 1 0 1.2-6.2L3.5 10" />
      <path d="M12 8v4.5l3 1.5" />
    </>
  ),
  monitor: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </>
  ),
  play: <path d="M7 5v14l11-7z" />,
  shield: (
    <path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6z" />
  ),
}

function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[name]}
    </svg>
  )
}

const NAV_LINKS = [
  { href: '#how', label: 'How it works' },
  { href: '#features', label: 'Features' },
  { href: '#pricing', label: 'Pricing' },
  { href: '#faq', label: 'FAQ' },
]

const STEPS = [
  {
    title: 'Open a project',
    body: 'Each project carries its environment, provider and region. The agent answers for that project, not in the abstract.',
  },
  {
    title: 'Ask in plain language',
    body: '“Check cluster health” or “plan a deploy of the API”. The run streams back as status, tool calls and text.',
  },
  {
    title: 'Review, then approve',
    body: 'The agent proposes, you decide. Every run and its events are journaled, so you can always read what happened.',
  },
]

const FEATURES: Array<{ icon: IconName; title: string; body: string }> = [
  {
    icon: 'folder',
    title: 'Projects as context',
    body: 'Environment, provider, region and health travel with every question. No pasting account names into a chat box.',
  },
  {
    icon: 'play',
    title: 'Runs you can watch',
    body: 'Status, tool calls, text and token usage stream in as they happen. Cancel a run mid-answer and keep the history.',
  },
  {
    icon: 'shield',
    title: 'Built to ask first',
    body: 'The harness is designed so that a write operation pauses for a confirmation and lands in the journal.',
  },
  {
    icon: 'history',
    title: 'Every run on record',
    body: 'Messages, runs and their events are stored per user and survive a restart. Open a project and read what happened last time.',
  },
  {
    icon: 'monitor',
    title: 'Desktop and web, one account',
    body: 'The desktop app does the work. The web portal shows your projects and account. One sign-in for both.',
  },
  {
    icon: 'chart',
    title: 'A console for the team',
    body: 'Admins get a separate backoffice with users, sessions, sign-ups over time and an audit trail.',
  },
]

const ROADMAP = [
  'Read-only cloud tools',
  'terraform plan',
  'kubectl get',
  'Approvals policy',
  'Social sign-in',
]

const FAQ = [
  {
    q: 'Is Rig ready to change production today?',
    a: 'Not yet. Rig today ships the harness: projects, a live agent chat, run history and an admin console. Read-only cloud tools, approvals and Terraform or Kubernetes tooling are the next milestones.',
  },
  {
    q: 'Which clouds does it work with?',
    a: 'Projects are modelled with a provider and region, and the seed workspaces cover AWS, GCP and a local cluster. Deep tooling for each provider is on the roadmap.',
  },
  {
    q: 'Do I need the desktop app?',
    a: 'Projects and agent runs live in the Electron app. The web portal is where you check projects and account details from any browser.',
  },
  {
    q: 'Can we run it on our own infrastructure?',
    a: 'Yes. The web portal, admin console, API and agent service ship as four Docker Compose services, and all data stays in your own SQLite volume.',
  },
  {
    q: 'Where does my model key live?',
    a: 'In the environment of the agent service only. It never reaches the desktop renderer or the browser.',
  },
]

const DEMO_PROJECTS = [
  { name: 'payments-prod', meta: 'production · AWS · eu-central-1', active: true },
  { name: 'edge-cluster', meta: 'staging · GCP · europe-west4', active: false },
  { name: 'data-platform', meta: 'development · Local · kind', active: false },
]

/** Statically rendered chat: no API calls, replays its entrance on demand. */
function HeroDemo() {
  const [take, setTake] = useState(0)

  return (
    <div className="demo-shell">
      <div className="demo" key={take}>
        <div className="demo-bar">
          <span className="demo-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="demo-title">Rig</span>
          <span className="demo-live">
            <i aria-hidden="true" />
            LIVE
          </span>
        </div>

        <div className="demo-body">
          <aside className="demo-side">
            <span className="demo-side-label">Projects</span>
            {DEMO_PROJECTS.map((project) => (
              <span
                key={project.name}
                className={`demo-project ${project.active ? 'active' : ''}`}
              >
                <strong>{project.name}</strong>
                <small>{project.meta}</small>
              </span>
            ))}
          </aside>

          <div className="demo-chat">
            <p className="demo-line demo-user" style={{ '--i': 0 } as CSSProperties}>
              Plan a deploy of the API service
            </p>

            <p className="demo-line demo-tool" style={{ '--i': 1 } as CSSProperties}>
              <span className="demo-tool-icon">
                <Icon name="check" size={13} />
              </span>
              <code>terraform.plan</code>
              <span className="demo-tool-state">done</span>
            </p>

            <div className="demo-line demo-answer" style={{ '--i': 2 } as CSSProperties}>
              <p>
                Planned a rollout for <code>api</code> in <strong>payments-prod</strong>.
              </p>
              <p className="demo-plan">
                <span className="ok">2 to add</span>
                <span className="warn">1 to change</span>
                <span className="muted">0 to destroy</span>
              </p>
            </div>

            <div
              className="demo-line demo-approval"
              style={{ '--i': 3 } as CSSProperties}
            >
              <div>
                <strong>Apply 3 changes to payments-prod?</strong>
                <small>The run waits here until you decide.</small>
              </div>
              <div className="demo-approval-actions">
                <span className="demo-btn">Deny</span>
                <span className="demo-btn primary">Approve</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <button
        type="button"
        className="demo-replay"
        onClick={() => setTake((value) => value + 1)}
      >
        <Icon name="play" size={13} />
        Replay
      </button>
    </div>
  )
}

function Pricing({ onSelect }: { onSelect: () => void }) {
  const [billing, setBilling] = useState<Billing>('yearly')

  return (
    <div className="pricing">
      <div className="billing" role="group" aria-label="Billing period">
        {(['monthly', 'yearly'] as const).map((period) => (
          <button
            key={period}
            type="button"
            className={`billing-option ${billing === period ? 'active' : ''}`}
            aria-pressed={billing === period}
            onClick={() => setBilling(period)}
          >
            {period === 'monthly' ? 'Monthly' : `Yearly · −${YEARLY_DISCOUNT}%`}
          </button>
        ))}
      </div>

      <div className="plan-grid">
        {PLANS.map((plan) => (
          <article
            key={plan.id}
            className={`plan ${plan.featured ? 'featured' : ''}`}
          >
            {plan.featured ? <span className="plan-flag">Most popular</span> : null}
            <h3>{plan.name}</h3>
            <p className="plan-tagline">{plan.tagline}</p>
            <p className="plan-price">
              <span className="plan-amount">{formatPrice(plan, billing)}</span>
              {plan.monthly === null ? (
                <span className="plan-unit">per contract</span>
              ) : plan.monthly === 0 ? (
                <span className="plan-unit">forever</span>
              ) : (
                <span className="plan-unit">
                  per user / month
                  {billing === 'yearly' ? ', billed yearly' : ''}
                </span>
              )}
            </p>
            <button
              type="button"
              className={`button ${plan.featured ? 'primary' : 'ghost'}`}
              onClick={onSelect}
            >
              {plan.cta}
              <Icon name="arrow" size={15} />
            </button>
            <ul className="plan-features">
              {plan.features.map((feature) => (
                <li key={feature}>
                  <Icon name="check" size={14} />
                  {feature}
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>

      <div className="compare" role="region" aria-label="Plan comparison">
        <table>
          <caption className="sr-only">What each plan includes</caption>
          <thead>
            <tr>
              <th scope="col">Compare plans</th>
              {PLANS.map((plan) => (
                <th key={plan.id} scope="col">
                  {plan.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PLAN_FEATURES.map((feature) => (
              <tr key={feature.label}>
                <th scope="row">{feature.label}</th>
                {feature.values.map((value, index) => (
                  <td key={index} className={value === '—' ? 'none' : ''}>
                    {value}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function Landing({ onGetStarted, onSignIn }: Props) {
  const root = useRef<HTMLDivElement>(null)

  // Sections fade in once, when they enter the viewport.
  useEffect(() => {
    const node = root.current
    if (!node) return
    const sections = Array.from(node.querySelectorAll<HTMLElement>('[data-reveal]'))
    if (typeof IntersectionObserver === 'undefined') {
      sections.forEach((section) => section.classList.add('is-inview'))
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          entry.target.classList.add('is-inview')
          observer.unobserve(entry.target)
        }
      },
      { rootMargin: '0px 0px -12% 0px' },
    )
    sections.forEach((section) => observer.observe(section))
    return () => observer.disconnect()
  }, [])

  return (
    <div className="landing" ref={root}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <header className="land-bar">
        <a className="brand" href="#top" aria-label="Rig, back to top">
          <span className="brand-mark">R</span>
          <span>
            <strong>Rig</strong>
            <small>Infrastructure agent</small>
          </span>
        </a>
        <nav className="land-nav" aria-label="Sections">
          {NAV_LINKS.map((link) => (
            <a key={link.href} href={link.href}>
              {link.label}
            </a>
          ))}
        </nav>
        <div className="land-bar-actions">
          <button type="button" className="button ghost small" onClick={onSignIn}>
            Sign in
          </button>
          <button type="button" className="button primary small" onClick={onGetStarted}>
            Get started
          </button>
        </div>
      </header>

      <main id="main">
        <section className="hero-land" id="top">
          <div className="hero-glow" aria-hidden="true" />
          <div className="hero-land-inner">
            <div className="hero-land-copy">
              <span className="pill">
                <i aria-hidden="true" />
                Live agent, desktop harness, early access
              </span>
              <h1>
                Your infrastructure, <em>one conversation</em> away.
              </h1>
              <p>
                Rig is a desktop harness where an AI agent works inside your
                projects: it reads the context, proposes a plan and waits for
                your approval before anything changes.
              </p>
              <div className="hero-land-actions">
                <button type="button" className="button primary large" onClick={onGetStarted}>
                  Get started
                  <Icon name="arrow" size={16} />
                </button>
                <a className="button ghost large" href="#pricing">
                  See plans
                </a>
              </div>
              <p className="hero-note">Free Starter plan · no card required</p>
            </div>
            <HeroDemo />
          </div>

          <ul className="stack-strip" aria-label="Built for">
            <li>AWS</li>
            <li>GCP</li>
            <li>Kubernetes</li>
            <li>Terraform</li>
            <li>LangGraph</li>
            <li>Electron</li>
          </ul>
        </section>

        <section className="land-section" id="how" data-reveal>
          <header className="section-head reveal">
            <span className="eyebrow">How it works</span>
            <h2>Three moves from question to a journaled run.</h2>
          </header>
          <ol className="steps">
            {STEPS.map((step, index) => (
              <li key={step.title} className="step reveal" style={{ '--i': index } as CSSProperties}>
                <span className="step-num">0{index + 1}</span>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="statement" data-reveal aria-label="The idea behind Rig">
          <p className="reveal">
            <span>The agent proposes.</span>
            <span className="alt">You approve.</span>
            <span className="dim">The journal remembers.</span>
          </p>
        </section>

        <section className="land-section" id="features" data-reveal>
          <header className="section-head reveal">
            <span className="eyebrow">Features</span>
            <h2>A harness, not another chat window.</h2>
          </header>
          <div className="feature-grid">
            {FEATURES.map((feature, index) => (
              <article
                key={feature.title}
                className="feature reveal"
                style={{ '--i': index } as CSSProperties}
              >
                <span className="feature-icon">
                  <Icon name={feature.icon} size={20} />
                </span>
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </article>
            ))}
          </div>

          <div className="roadmap reveal">
            <span className="roadmap-label">Next on the roadmap</span>
            <ul>
              {ROADMAP.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        </section>

        <section className="land-section" id="pricing" data-reveal>
          <header className="section-head reveal">
            <span className="eyebrow">Plans</span>
            <h2>Start free. Grow when your team does.</h2>
          </header>
          <div className="reveal">
            <Pricing onSelect={onGetStarted} />
          </div>
        </section>

        <section className="land-section land-section-narrow" id="faq" data-reveal>
          <header className="section-head reveal">
            <span className="eyebrow">FAQ</span>
            <h2>Questions we hear first.</h2>
          </header>
          <div className="faq">
            {FAQ.map((item, index) => (
              <details key={item.q} className="reveal" style={{ '--i': index } as CSSProperties}>
                <summary>
                  {item.q}
                  <span className="faq-mark" aria-hidden="true" />
                </summary>
                <p>{item.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="cta-band" data-reveal>
          <div className="cta-band-inner reveal">
            <span className="eyebrow">Early access</span>
            <h2>Give your infrastructure a harness.</h2>
            <p>
              Create an account, open a project in the desktop app and watch the
              first run stream back.
            </p>
            <div className="hero-land-actions">
              <button type="button" className="button primary large" onClick={onGetStarted}>
                Create an account
                <Icon name="arrow" size={16} />
              </button>
              <button type="button" className="button ghost large" onClick={onSignIn}>
                Sign in
              </button>
            </div>
          </div>
        </section>
      </main>

      <footer className="land-foot">
        <div className="brand">
          <span className="brand-mark">R</span>
          <span>
            <strong>Rig</strong>
            <small>Infrastructure agent</small>
          </span>
        </div>
        <nav aria-label="Footer">
          {NAV_LINKS.map((link) => (
            <a key={link.href} href={link.href}>
              {link.label}
            </a>
          ))}
        </nav>
        <span>Rig workspace · projects and agent runs</span>
      </footer>
    </div>
  )
}
