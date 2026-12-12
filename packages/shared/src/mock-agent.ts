import type { ChatEvent, ChatRequest, Project } from './types'

/**
 * Deterministic mock agent.
 *
 * The live runtime will be a Python sidecar (the stack used in demo1), but the
 * transport is already the real one: ordered status, tool and text events. The
 * Electron main process consumes this generator and forwards events over IPC,
 * so swapping in the real service later only changes the producer.
 */

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('Aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

type Intent = 'status' | 'deploy' | 'cost' | 'greeting' | 'help' | 'default'

function detectIntent(message: string): Intent {
  const text = message.toLowerCase()
  if (/^(hi|hey|hello|привет|здравствуй)\b/.test(text)) return 'greeting'
  if (/(deploy|release|rollout|ship|выкат|деплой)/.test(text)) return 'deploy'
  if (/(status|health|cluster|pod|node|kube|healthy|статус|здоров)/.test(text))
    return 'status'
  if (/(cost|bill|spend|budget|затрат|стоим|расход)/.test(text)) return 'cost'
  if (/(help|what can|how do|возможн|умеешь|как)/.test(text)) return 'help'
  return 'default'
}

function statusReply(project: Project): string {
  return `Here is the current picture for **${project.name}** (\`${project.environment}\`, ${project.provider} · ${project.region}):

| Signal | Value | State |
| --- | --- | --- |
| Control plane | api.${project.name}.internal | OK |
| Nodes ready | 12 / 12 | OK |
| Pending rollout | 0 | OK |
| Error rate (5m) | 0.14% | OK |
| p99 latency | 182 ms | OK |

Nothing needs attention right now. The last control-plane reconciliation finished 12 minutes ago.

I can dig into a namespace, compare this against the previous week, or draft a runbook for the next change.`
}

function deployReply(project: Project): string {
  const service = project.name.includes('payments') ? 'ledger-worker' : 'edge-router'
  return `Planned a rollout for \`${service}\` in **${project.name}**.

\`\`\`hcl
# terraform plan (mock)
Plan: 2 to add, 1 to change, 0 to destroy.

+ aws_ecs_task_definition.${service}   (revision 48)
~ aws_ecs_service.${service}           (task_definition)
+ aws_appautoscaling_policy.${service} (cpu target 65%)
\`\`\`

Before I can execute anything for real, the harness will ask for approval and record the run. For this walkthrough the plan is read-only:

1. Build and sign the image — \`${service}:2026.12.04\`
2. Canary 10% for 5 minutes, abort on error rate > 1%
3. Promote to 100% and watch for 15 minutes

Shall I write this up as a runbook in the project, or adjust the canary window?`
}

function costReply(project: Project): string {
  return `Rough spend for **${project.name}** over the last 7 days:

| Scope | Spend | Δ vs previous week |
| --- | --- | --- |
| Compute | $412.80 | +6% |
| Storage | $88.10 | +1% |
| Egress | $31.44 | −12% |
| **Total** | **$532.34** | **+3%** |

The largest single driver is the ${project.name.includes('edge') ? 'egress from edge nodes' : 'ingestion fleet'} during weekday peak hours. A 30% spot mix on the batch workers would save roughly $70/month in the mock model.

Want me to sketch the change as a Terraform diff?`
}

function helpReply(project: Project): string {
  return `I am the Rig harness for **${project.name}**. Right now I run on a local mock, so nothing leaves this machine.

What works in this scaffold:

- Streaming replies over a real event protocol (status → tool → text → usage)
- Projects with environment, provider and health, kept in memory for now
- A tool strip that will show \`terraform\`, \`kubectl\` and cloud calls
- Cancelling a run mid-stream

The next step is swapping the mock producer for the Python LangGraph service from demo1. Try **"check cluster health"** or **"plan a deploy"** to see the event flow.`
}

function defaultReply(project: Project, message: string): string {
  return `Working in **${project.name}** (${project.environment}). You asked:

> ${message.trim().slice(0, 280)}

This is the mock runtime, so I will not touch anything. I can still shape the answer the way the real harness will: inspect the project, call a read-only tool, then summarize.

For a useful next step, try one of these:

1. **"check cluster health"** — tool call plus a status table
2. **"plan a deploy"** — a mock Terraform plan with a rollout checklist
3. **"what can you do?"** — a tour of the harness

When the live agent is connected, the same messages will run against the Python LangGraph service with real infrastructure tools.`
}

function planFor(intent: Intent, project: Project) {
  switch (intent) {
    case 'status':
      return {
        name: 'aws.eks.describe-cluster',
        detail: `${project.name} · ${project.region}`,
        text: statusReply(project),
      }
    case 'deploy':
      return {
        name: 'terraform.plan',
        detail: `${project.name}/infra · read-only`,
        text: deployReply(project),
      }
    case 'cost':
      return {
        name: 'aws.ce.get-cost-and-usage',
        detail: `${project.name} · last 7 days`,
        text: costReply(project),
      }
    default:
      return null
  }
}

/**
 * `/compact` on the mock runtime. It cannot read the thread with a model, so
 * it keeps the same shape as the live briefing: project facts, what was asked
 * and what is still open. The next prompt carries this instead of the history.
 */
async function* mockCompaction(
  request: ChatRequest,
  project: Project,
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  yield { type: 'status', status: 'planning' }
  await sleep(180, signal)
  yield { type: 'status', status: 'thinking' }
  await sleep(260, signal)

  const asked = request.history
    .filter((turn) => turn.role === 'user')
    .map((turn) => turn.content.trim().replace(/\s+/g, ' ').slice(0, 160))
    .slice(-3)
  const answered = request.history.filter(
    (turn) => turn.role === 'assistant',
  ).length

  const briefing = [
    '## Conversation so far',
    '',
    `- **Project:** ${project.name} (${project.environment}, ${project.provider} · ${project.region}).`,
    `- **Requests:** ${asked.length > 0 ? asked.map((item) => `“${item}”`).join('; ') : 'none yet'}.`,
    `- **Exchanges:** ${answered} reply${answered === 1 ? '' : 's'} before this point.`,
    '- **Open:** the older transcript is no longer sent; ask for the missing detail again if it matters.',
    '',
    '_Compacted by the mock runtime._',
  ].join('\n')

  yield { type: 'status', status: 'executing' }
  for (const chunk of briefing.match(/\s+|\S+/g) ?? []) {
    await sleep(10, signal)
    yield { type: 'text', delta: chunk }
  }

  yield {
    type: 'done',
    usage: {
      inputTokens: 240 + request.history.length * 40,
      outputTokens: Math.ceil(briefing.length / 4),
    },
  }
}

export async function* mockAgentRun(
  request: ChatRequest,
  project: Project,
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  if (request.compact) {
    yield* mockCompaction(request, project, signal)
    return
  }

  const intent = detectIntent(request.message)

  yield { type: 'status', status: 'planning' }
  await sleep(260, signal)

  const plan = planFor(intent, project)

  if (plan) {
    yield {
      type: 'tool',
      tool: {
        id: `tool_${request.runId}`,
        name: plan.name,
        detail: plan.detail,
        state: 'running',
      },
    }
    yield { type: 'status', status: 'thinking' }
    await sleep(520, signal)
    yield {
      type: 'tool',
      tool: {
        id: `tool_${request.runId}`,
        name: plan.name,
        detail: plan.detail,
        state: 'done',
      },
    }
  } else {
    yield { type: 'status', status: 'thinking' }
    await sleep(420, signal)
  }

  let reply: string
  switch (intent) {
    case 'greeting':
      reply = `Hello. I am **Rig**, your infrastructure harness.\n\nI have **${project.name}** open — ${project.description}\n\nAsk me for cluster health, a deploy plan or a cost breakdown. Everything runs on the local mock for now.`
      break
    case 'help':
      reply = helpReply(project)
      break
    default:
      reply = plan?.text ?? defaultReply(project, request.message)
  }

  yield { type: 'status', status: 'executing' }
  for (const chunk of reply.match(/\s+|\S+/g) ?? []) {
    await sleep(14, signal)
    yield { type: 'text', delta: chunk }
  }

  yield {
    type: 'done',
    usage: {
      inputTokens: 180 + request.message.length * 2 + request.history.length * 40,
      outputTokens: Math.ceil(reply.length / 4),
    },
  }
}
