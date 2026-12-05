import { serve } from '@hono/node-server'
import { app } from './app'
import { ensureDemoAccount } from './auth'
import { config } from './config'
import { migrateSchema } from './schema'

await migrateSchema()
await ensureDemoAccount()

serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.info(`Rig API listening on http://localhost:${info.port}`)
})
