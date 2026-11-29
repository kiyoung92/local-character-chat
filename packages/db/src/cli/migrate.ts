import { createDbClient } from '../client.js';
import { runMigrations } from '../migrate.js';
import { loadDatabaseUrl, sanitizeErrorMessage } from './database-url.js';

// make migrate: 미적용 마이그레이션을 적용한다 (재실행 시 no-op)
async function main(): Promise<number> {
  const env = loadDatabaseUrl();
  if (!env.ok) {
    process.stderr.write(`migrate: ${env.message}\n`);
    return 1;
  }
  // 마이그레이션은 오래 걸리는 DDL이 있을 수 있어 서버 측 제한 시간을 끈다.
  // 0은 시작 파라미터로 명시적으로 전달되므로 DB/역할 수준의 statement_timeout 설정도 덮어쓴다.
  const client = createDbClient(env.url, {
    max: 1,
    applicationName: 'lcc-migrate',
    statementTimeoutMs: 0,
    idleInTransactionSessionTimeoutMs: 0,
  });
  try {
    await runMigrations(client.db);
    process.stdout.write('migrate: database is up to date\n');
    return 0;
  } catch (error: unknown) {
    process.stderr.write(`migrate: failed: ${sanitizeErrorMessage(error)}\n`);
    return 1;
  } finally {
    await client.close();
  }
}

process.exitCode = await main();
