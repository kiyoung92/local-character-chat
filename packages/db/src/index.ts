// @lcc/db: Drizzle 스키마, 클라이언트, 마이그레이션/시드
export {
  createDbClient,
  DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
  DEFAULT_STATEMENT_TIMEOUT_MS,
} from './client.js';
export type { Database, DbClient, DbClientOptions, DbSchema } from './client.js';
export { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
export { LOCAL_USER_DISPLAY_NAME, seedLocalUser } from './seed.js';
export { createPersonaRepository } from './repositories/personas.js';
export type {
  CreatePersonaData,
  PersonaConflict,
  PersonaNotFound,
  PersonaRecord,
  PersonaRepository,
  PersonaRepositoryError,
  UpdatePersonaData,
} from './repositories/personas.js';
export {
  PG_CHECK_VIOLATION,
  PG_FOREIGN_KEY_VIOLATION,
  PG_UNIQUE_VIOLATION,
  pgErrorCode,
  pgErrorConstraint,
} from './repositories/pg-error.js';
export { EMBEDDING_DIMENSIONS } from './schema/_helpers.js';
export * from './schema/index.js';
