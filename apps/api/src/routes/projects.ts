import { Hono, type Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { CreateProjectInput } from '@rig/shared'
import type { AppEnv } from '../middleware/session'
import {
  ProjectNameConflict,
  createProject,
  createRun,
  createThread,
  deleteProject,
  finishRun,
  getProjectThread,
  getRun,
  getThread,
  listProjectCharts,
  listProjectDiagrams,
  listProjectObservability,
  listProjectStats,
  listProjects,
  listRunEvents,
  listRuns,
  listThreads,
  updateProject,
  type CreateRunInput,
  type FinishRunInput,
} from '../project-store'

/** Session-scoped control plane: projects, threads and runs. */
export const projectRoutes = new Hono<AppEnv>()


function userId(c: Context<AppEnv>): string {
  const session = c.get('session')
  if (!session) throw new HTTPException(401, { message: 'Not signed in.' })
  return session.user.id
}

function badRequest(error: unknown): never {
  if (error instanceof ProjectNameConflict) {
    throw new HTTPException(409, { message: error.message })
  }
  throw new HTTPException(400, {
    message: error instanceof Error ? error.message : 'Invalid request.',
  })
}

projectRoutes.get('/projects', (c) => {
  return c.json({ projects: listProjects(userId(c)) })
})

projectRoutes.post('/projects', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | CreateProjectInput
    | null
  if (!body || typeof body.name !== 'string' || typeof body.environment !== 'string') {
    throw new HTTPException(400, { message: 'name and environment are required.' })
  }
  if (!['production', 'staging', 'development'].includes(body.environment)) {
    throw new HTTPException(400, { message: 'Unknown environment.' })
  }

  try {
    const project = createProject(userId(c), {
      name: body.name,
      description: typeof body.description === 'string' ? body.description : '',
      environment: body.environment,
      directory:
        typeof body.directory === 'string' ? body.directory : null,
    })
    return c.json({ project }, 201)
  } catch (error) {
    return badRequest(error)
  }
})

projectRoutes.patch('/projects/:projectId', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | {
        directory?: string | null
        accessNotes?: string
        complete?: boolean
      }
    | null
  if (!body) {
    throw new HTTPException(400, { message: 'A project update is required.' })
  }
  if (
    body.directory !== undefined &&
    body.directory !== null &&
    typeof body.directory !== 'string'
  ) {
    throw new HTTPException(400, { message: 'directory must be a string.' })
  }
  if (
    body.accessNotes !== undefined &&
    typeof body.accessNotes !== 'string'
  ) {
    throw new HTTPException(400, { message: 'accessNotes must be a string.' })
  }

  const project = updateProject(userId(c), c.req.param('projectId'), {
    directory: body.directory,
    accessNotes:
      typeof body.accessNotes === 'string'
        ? body.accessNotes.slice(0, 4000)
        : undefined,
    complete: body.complete === true,
  })
  if (!project) throw new HTTPException(404, { message: 'Project not found.' })
  return c.json({ project })
})

projectRoutes.delete('/projects/:projectId', (c) => {
  if (!deleteProject(userId(c), c.req.param('projectId'))) {
    throw new HTTPException(404, { message: 'Project not found.' })
  }
  return c.json({ ok: true })
})

projectRoutes.get('/projects/:projectId/thread', (c) => {
  const detail = getProjectThread(userId(c), c.req.param('projectId'))
  if (!detail) throw new HTTPException(404, { message: 'Project not found.' })
  return c.json(detail)
})

projectRoutes.get('/projects/:projectId/threads', (c) => {
  const projectId = c.req.param('projectId')
  const detail = getProjectThread(userId(c), projectId)
  if (!detail) throw new HTTPException(404, { message: 'Project not found.' })
  return c.json({ threads: listThreads(userId(c), projectId) })
})

projectRoutes.post('/projects/:projectId/threads', (c) => {
  const projectId = c.req.param('projectId')
  if (!getProjectThread(userId(c), projectId)) {
    throw new HTTPException(404, { message: 'Project not found.' })
  }
  try {
    return c.json({ thread: createThread(userId(c), projectId) }, 201)
  } catch (error) {
    return badRequest(error)
  }
})

projectRoutes.get('/projects/:projectId/runs', (c) => {
  const projectId = c.req.param('projectId')
  const detail = getProjectThread(userId(c), projectId)
  if (!detail) throw new HTTPException(404, { message: 'Project not found.' })
  return c.json({ runs: listRuns(userId(c), projectId) })
})

projectRoutes.get('/projects/:projectId/charts', (c) => {
  const projectId = c.req.param('projectId')
  const detail = getProjectThread(userId(c), projectId)
  if (!detail) throw new HTTPException(404, { message: 'Project not found.' })
  return c.json({ charts: listProjectCharts(userId(c), projectId) })
})

projectRoutes.get('/projects/:projectId/stats', (c) => {
  const projectId = c.req.param('projectId')
  const detail = getProjectThread(userId(c), projectId)
  if (!detail) throw new HTTPException(404, { message: 'Project not found.' })
  return c.json({ stats: listProjectStats(userId(c), projectId) })
})

projectRoutes.get('/projects/:projectId/diagrams', (c) => {
  const projectId = c.req.param('projectId')
  const detail = getProjectThread(userId(c), projectId)
  if (!detail) throw new HTTPException(404, { message: 'Project not found.' })
  return c.json({ diagrams: listProjectDiagrams(userId(c), projectId) })
})

projectRoutes.get('/projects/:projectId/observability', (c) => {
  const projectId = c.req.param('projectId')
  const detail = getProjectThread(userId(c), projectId)
  if (!detail) throw new HTTPException(404, { message: 'Project not found.' })
  return c.json({
    observability: listProjectObservability(userId(c), projectId),
  })
})

projectRoutes.get('/runs/:runId/events', (c) => {
  const runId = c.req.param('runId')
  if (!getRun(userId(c), runId)) {
    throw new HTTPException(404, { message: 'Run not found.' })
  }
  return c.json({ events: listRunEvents(userId(c), runId) })
})

projectRoutes.get('/threads/:threadId', (c) => {
  const detail = getThread(userId(c), c.req.param('threadId'))
  if (!detail) throw new HTTPException(404, { message: 'Thread not found.' })
  return c.json(detail)
})

projectRoutes.post('/threads/:threadId/runs', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | (CreateRunInput & { projectId?: string })
    | null
  if (
    !body ||
    typeof body.id !== 'string' ||
    typeof body.userMessageId !== 'string' ||
    typeof body.assistantMessageId !== 'string' ||
    typeof body.message !== 'string' ||
    typeof body.projectId !== 'string'
  ) {
    throw new HTTPException(400, {
      message: 'id, projectId, message and message ids are required.',
    })
  }
  if (body.runtime !== 'mock' && body.runtime !== 'live') {
    throw new HTTPException(400, { message: 'runtime must be mock or live.' })
  }
  if (body.compact !== undefined && typeof body.compact !== 'boolean') {
    throw new HTTPException(400, { message: 'compact must be a boolean.' })
  }

  try {
    const detail = createRun(
      userId(c),
      body.projectId,
      c.req.param('threadId'),
      body,
    )
    return c.json(detail, 201)
  } catch (error) {
    return badRequest(error)
  }
})

projectRoutes.patch('/runs/:runId', async (c) => {
  const body = (await c.req.json().catch(() => null)) as
    | FinishRunInput
    | null
  if (!body || typeof body.status !== 'string') {
    throw new HTTPException(400, { message: 'status is required.' })
  }
  if (!['done', 'error', 'cancelled'].includes(body.status)) {
    throw new HTTPException(400, { message: 'Unknown run status.' })
  }

  const run = finishRun(userId(c), c.req.param('runId'), {
    status: body.status,
    content: typeof body.content === 'string' ? body.content : undefined,
    error: typeof body.error === 'string' ? body.error : null,
    usage: body.usage ?? null,
    tools: Array.isArray(body.tools) ? body.tools : undefined,
    blocks: Array.isArray(body.blocks) ? body.blocks : undefined,
    events: Array.isArray(body.events) ? body.events : undefined,
  })
  if (!run) throw new HTTPException(404, { message: 'Run not found.' })
  return c.json({ run })
})
