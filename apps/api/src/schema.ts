import { getMigrations } from 'better-auth/db/migration'
import { initAdminSchema } from './admin-store'
import { initProjectSchema } from './project-store'
import { auth } from './auth'

/**
 * Creates or updates the Better Auth tables and the admin audit table.
 *
 * Runs on every API start: a fresh checkout should boot without a manual
 * migration step, and the operation is a no-op once the schema matches.
 */
export async function migrateSchema(): Promise<void> {
  const { runMigrations, toBeCreated, toBeAdded } = await getMigrations(
    auth.options,
  )

  for (const table of toBeCreated) {
    console.info(`create table ${table.table}`)
  }
  for (const table of toBeAdded) {
    console.info(`add columns to ${table.table}`)
  }

  await runMigrations()
  initAdminSchema()
  initProjectSchema()
}
