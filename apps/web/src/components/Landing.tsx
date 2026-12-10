import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { PLAN_FEATURES, PLANS, YEARLY_DISCOUNT, formatPrice, type Billing } from '../pricing'

const GITHUB_URL = 'https://github.com/DZiniar/rig-infrastructure-agent'
const DOCS_URL = `${GITHUB_URL}#readme`
const QUICKSTART_URL = `${GITHUB_URL}#quick-start`
const LICENSE_URL = `${GITHUB_URL}/blob/main/LICENSE`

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
  { href: '#how', label: 'Product' },
  { href: '#open-source', label: 'Open source' },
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
    body: '“What runs in this workspace?” or “Find the deploy config”. The run streams back as status, tool calls and text.',
  },
  {
    title: 'Read the journal',
    body: 'Every run and its events are stored, so you can always see what the agent read and what it answered.',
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
    title: 'Read-only by default',
    body: 'The agent can list, read and search the workspace. Write tools and approvals are the next milestone, not a hidden switch.',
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
    q: 'Is Rig open source?',
    a: 'Yes. The desktop app, web portal, admin console, API, agent runtime and Go tools are MIT licensed and live in one public repository. Issues, commits and the roadmap are public.',
  },
  {
    q: 'How do I run it?',
    a: 'Clone the repository, run pnpm install, uv sync and make tools, copy .env.example to .env, then make dev. Docker Compose runs the same stack on one host. The README has the exact commands.',
  },
  {
    q: 'Do I have to pay to use it?',
    a: 'No. Self-hosting the MIT core is free and no account is required. Hosted and Enterprise plans are early access for teams that want the box managed; there is no billing integration yet.',
  },
  {
    q: 'Is Rig ready to change production today?',
    a: 'Not yet. The agent has read-only workspace tools today. Write tools, approvals and the Terraform and Kubernetes integrations are the next milestones.',
  },
  {
    q: 'Can we run it on our own infrastructure?',
    a: 'Yes. The web portal, admin console, API and agent ship as Docker Compose services, and all data stays in your own SQLite volume. Bring your own model key.',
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
              What runs in checkout-lab?
            </p>

            <p className="demo-line demo-tool" style={{ '--i': 1 } as CSSProperties}>
              <span className="demo-tool-icon">
                <Icon name="check" size={13} />
              </span>
              <code>list_directory</code>
              <span className="demo-tool-state">done</span>
            </p>

            <div className="demo-line demo-answer" style={{ '--i': 2 } as CSSProperties}>
              <p>
                Seven services in <strong>checkout-lab</strong>.
              </p>
              <p className="demo-plan">
                <span className="ok">gateway</span>
                <span className="ok">catalog</span>
                <span className="ok">orders</span>
                <span className="muted">payments</span>
                <span className="muted">notifications</span>
                <span className="muted">logger</span>
              </p>
            </div>

            <div className="demo-line demo-answer demo-readonly" style={{ '--i': 3 } as CSSProperties}>
              <p>
                Next I can read <code>gateway/.env.example</code>. Read-only tools
                will not change anything.
              </p>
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
            {plan.featured ? (
              <span className="plan-flag">
                {plan.earlyAccess ? 'Early access' : 'Most popular'}
              </span>
            ) : null}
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
            {plan.href ? (
              <a
                className={`button ${plan.featured ? 'primary' : 'ghost'}`}
                href={plan.href}
                target="_blank"
                rel="noreferrer"
              >
                {plan.cta}
                <Icon name="arrow" size={15} />
              </a>
            ) : (
              <button
                type="button"
                className={`button ${plan.featured ? 'primary' : 'ghost'}`}
                onClick={onSelect}
              >
                {plan.cta}
                <Icon name="arrow" size={15} />
              </button>
            )}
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
          <a
            className="button ghost small"
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
          >
            GitHub
          </a>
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
                Open source · MIT · early access
              </span>
              <h1>
                The open source <em>infrastructure agent</em>.
              </h1>
              <p>
                Rig is a desktop harness where an AI agent works inside your
                projects: it reads the context, proposes writes and commands,
                and waits for your approval before anything changes. Run it on
                your machine, bring your own model key and keep every run in
                your own SQLite.
              </p>
              <div className="hero-land-actions">
                <a
                  className="button primary large"
                  href={QUICKSTART_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  Run it locally
                  <Icon name="arrow" size={16} />
                </a>
                <button type="button" className="button ghost large" onClick={onGetStarted}>
                  Open the live portal
                </button>
              </div>
              <p className="hero-note">
                MIT licensed · self-hosted · no account required to run it
              </p>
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
            <span>Read-only tools.</span>
            <span className="alt">Local data.</span>
            <span className="dim">Journaled runs.</span>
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

        <section className="land-section" id="open-source" data-reveal>
          <div className="repo-band reveal">
            <div className="repo-band-copy">
              <span className="eyebrow">Open source</span>
              <h2>The whole stack is in one MIT repository.</h2>
              <p>
                Desktop app, web portal, admin console, Hono API, LangGraph agent
                and Go tools. Clone it, run it, change it. Issues, commits and
                the roadmap are public, and no private service is required.
              </p>
              <div className="hero-land-actions">
                <a
                  className="button primary large"
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  Star on GitHub
                  <Icon name="arrow" size={16} />
                </a>
                <a
                  className="button ghost large"
                  href={DOCS_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  Read the docs
                </a>
              </div>
            </div>
            <ul className="repo-facts">
              <li>
                <strong>MIT</strong>
                <span>Use, modify and ship it.</span>
              </li>
              <li>
                <strong>1 repo</strong>
                <span>Every app, tool and contract in one tree.</span>
              </li>
              <li>
                <strong>0 lock-in</strong>
                <span>Your model key, your SQLite, Docker Compose.</span>
              </li>
            </ul>
          </div>
        </section>

        <section className="land-section" id="pricing" data-reveal>
          <header className="section-head reveal">
            <span className="eyebrow">Plans</span>
            <h2>Free to self-host. Paid when you want it managed.</h2>
            <p className="section-lede">
              The MIT core stays free. Hosted and Enterprise plans are early
              access for teams that want the box managed, with no billing
              integration yet.
            </p>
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
            <span className="eyebrow">Open source</span>
            <h2>Read the code. Run the agent.</h2>
            <p>
              Clone the repository, run the stack locally, and open your first
              project. MIT licensed, no account required to run it.
            </p>
            <div className="hero-land-actions">
              <a
                className="button primary large"
                href={GITHUB_URL}
                target="_blank"
                rel="noreferrer"
              >
                Star on GitHub
                <Icon name="arrow" size={16} />
              </a>
              <button type="button" className="button ghost large" onClick={onGetStarted}>
                Get started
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
          <a href={GITHUB_URL} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a href={DOCS_URL} target="_blank" rel="noreferrer">
            Docs
          </a>
          <a href={LICENSE_URL} target="_blank" rel="noreferrer">
            License
          </a>
          <a href="#pricing">Pricing</a>
        </nav>
        <span>MIT licensed · open source infrastructure agent</span>
      </footer>
    </div>
  )
}
