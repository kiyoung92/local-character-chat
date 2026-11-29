import path from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';

import type { Database } from './client.js';

// 커밋된 SQL 마이그레이션 폴더 (src/와 dist/ 모두에서 ../migrations)
export const MIGRATIONS_FOLDER = path.resolve(import.meta.dirname, '..', 'migrations');

// 미적용 마이그레이션을 순서대로 적용한다. 앱은 부팅 시 자동 마이그레이션하지 않는다 (make migrate 전용).
export async function runMigrations(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}
