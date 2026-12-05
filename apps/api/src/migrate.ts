import { migrateSchema } from './schema'

await migrateSchema()
console.info('Auth and admin schemas are up to date.')
