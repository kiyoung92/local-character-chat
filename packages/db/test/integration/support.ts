import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { WORKSPACE_ROOT, startPostgres } from '@lcc/testing';
import type { PostgresTestContainer } from '@lcc/testing';
import type pg from 'pg';

import { createDbClient, runMigrations } from '../../src/index.js';
import type { DbClient } from '../../src/index.js';

// db 통합 테스트 공통 헬퍼: pgvector 컨테이너 기동, 마이그레이션 적용, 테스트 데이터 삽입

export interface TestDatabase {
  readonly client: DbClient;
  readonly postgres: PostgresTestContainer;
  readonly stop: () => Promise<void>;
}

// 컨테이너를 띄우고 커밋된 마이그레이션을 모두 적용한다
export async function startMigratedDatabase(): Promise<TestDatabase> {
  const postgres = await startPostgres();
  const client = createDbClient(postgres.url, { max: 4, applicationName: 'lcc-db-test' });
  await runMigrations(client.db);
  return {
    client,
    postgres,
    stop: async () => {
      await client.close();
      await postgres.container.stop();
    },
  };
}

// 마이그레이션 없이 빈 데이터베이스만 필요할 때
export async function startEmptyDatabase(): Promise<TestDatabase> {
  const postgres = await startPostgres();
  const client = createDbClient(postgres.url, { max: 4, applicationName: 'lcc-db-test' });
  return {
    client,
    postgres,
    stop: async () => {
      await client.close();
      await postgres.container.stop();
    },
  };
}

// 모든 데이터 행을 지운다 (스키마와 마이그레이션 기록은 유지)
export async function resetData(pool: pg.Pool): Promise<void> {
  await pool.query(
    'TRUNCATE users, blobs, gpu_lease, outbox, processed_events, dead_letters, app_settings RESTART IDENTITY CASCADE',
  );
}

// 쿼리가 실패해야 하는 경우 PostgreSQL SQLSTATE 코드를 돌려준다 (성공하면 undefined)
export async function sqlState(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      return error.code;
    }
    throw error;
  }
}

export interface PgFailure {
  readonly code: string | undefined;
  readonly constraint: string | undefined;
  readonly message: string;
}

// 쿼리가 실패해야 하는 경우 SQLSTATE, 제약 이름, 메시지를 돌려준다 (성공하면 undefined)
export async function pgFailure(run: () => Promise<unknown>): Promise<PgFailure | undefined> {
  try {
    await run();
    return undefined;
  } catch (error: unknown) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return {
      code: 'code' in error && typeof error.code === 'string' ? error.code : undefined,
      constraint: 'constraint' in error && typeof error.constraint === 'string' ? error.constraint : undefined,
      message: error.message,
    };
  }
}

// SQLSTATE 상수
export const PG_CODE = {
  notNullViolation: '23502',
  foreignKeyViolation: '23503',
  uniqueViolation: '23505',
  checkViolation: '23514',
  // integrity_constraint_violation (character_versions 가드 트리거)
  integrityConstraintViolation: '23000',
  invalidTextRepresentation: '22P02',
  dataException: '22000',
  generatedAlways: '428C9',
} as const;

export function vectorLiteral(dimensions: number): string {
  return `[${Array.from({ length: dimensions }, () => '0.5').join(',')}]`;
}

export function sha256Like(seed: string): string {
  return seed.repeat(64).slice(0, 64);
}

async function insertReturningId(pool: pg.Pool, text: string, values: readonly unknown[]): Promise<string> {
  const result = await pool.query<{ id: string }>(text, [...values]);
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(`insert returned no row: ${text}`);
  }
  return row.id;
}

export function insertUser(pool: pg.Pool, displayName = 'tester'): Promise<string> {
  return insertReturningId(pool, 'INSERT INTO users (display_name) VALUES ($1) RETURNING id', [displayName]);
}

export function insertCharacter(pool: pg.Pool, ownerId: string, name = 'character'): Promise<string> {
  return insertReturningId(pool, 'INSERT INTO characters (owner_id, name) VALUES ($1, $2) RETURNING id', [ownerId, name]);
}

export function insertVersion(pool: pg.Pool, characterId: string, versionNo = 1): Promise<string> {
  return insertReturningId(
    pool,
    "INSERT INTO character_versions (character_id, version_no, lang, prompt_hash) VALUES ($1, $2, 'ko', 'hash') RETURNING id",
    [characterId, versionNo],
  );
}

export function insertSession(pool: pg.Pool, ownerId: string, characterId: string, versionId: string): Promise<string> {
  return insertReturningId(
    pool,
    "INSERT INTO chat_sessions (owner_id, character_id, character_version_id, model_profile_id) VALUES ($1, $2, $3, 'qwen3-8b') RETURNING id",
    [ownerId, characterId, versionId],
  );
}

export function insertMessage(
  pool: pg.Pool,
  sessionId: string,
  options: {
    readonly parentId?: string | null;
    readonly role?: string;
    readonly status?: string;
    readonly content?: string;
  } = {},
): Promise<string> {
  const id = randomUUID();
  return insertReturningId(
    pool,
    'INSERT INTO messages (id, session_id, parent_id, role, status, content) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
    [id, sessionId, options.parentId ?? null, options.role ?? 'user', options.status ?? 'complete', options.content ?? ''],
  );
}

export function insertPersona(pool: pg.Pool, ownerId: string, name = 'persona'): Promise<string> {
  return insertReturningId(pool, 'INSERT INTO personas (owner_id, name) VALUES ($1, $2) RETURNING id', [ownerId, name]);
}

export async function insertBlob(pool: pg.Pool, sha: string): Promise<string> {
  return insertReturningId(pool, "INSERT INTO blobs (id, mime, byte_size) VALUES ($1, 'image/png', 10) RETURNING id", [sha]);
}

// 사용자 -> 캐릭터 -> 버전 -> 세션 한 벌을 만들고 ID들을 돌려준다
export interface SessionFixture {
  readonly userId: string;
  readonly characterId: string;
  readonly versionId: string;
  readonly sessionId: string;
}

export async function insertSessionFixture(pool: pg.Pool): Promise<SessionFixture> {
  const userId = await insertUser(pool);
  const characterId = await insertCharacter(pool, userId);
  const versionId = await insertVersion(pool, characterId);
  const sessionId = await insertSession(pool, userId, characterId, versionId);
  return { userId, characterId, versionId, sessionId };
}

// 대여한 연결을 풀에 돌려주기 전에 열린 트랜잭션을 롤백한다. 단언이 COMMIT/ROLLBACK 전에 던져도 잠금과
// 열린(또는 중단된) 트랜잭션이 풀에 남아 다음 테스트를 오염시키지 않게 한다. 이미 끝난 트랜잭션이면 ROLLBACK은 경고만 낸다.
export async function releaseClient(client: pg.PoolClient): Promise<void> {
  let broken = false;
  try {
    await client.query('ROLLBACK');
  } catch {
    // 롤백조차 실패한 연결은 재사용하지 않고 폐기한다
    broken = true;
  } finally {
    client.release(broken);
  }
}

// 다른 연결이 행 잠금을 기다리는 상태가 될 때까지 기다린다 (최대 10초).
// expectedWaiters 이상의 연결이 실제로 다른 백엔드에 막혀 있을 때 돌아온다 (wait_event_type = 'Lock'이면서
// pg_blocking_pids가 비어 있지 않은 활성 백엔드). 막힌 문장을 더 좁히려면 queryPattern(ILIKE 패턴)을 준다.
export async function waitForLockWaiter(pool: pg.Pool, expectedWaiters = 1, queryPattern = '%'): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await pool.query<{ waiting: string }>(
      `SELECT count(*)::text AS waiting FROM pg_stat_activity
       WHERE datname = current_database() AND pid <> pg_backend_pid()
         AND state = 'active' AND wait_event_type = 'Lock'
         AND cardinality(pg_blocking_pids(pid)) > 0
         AND query ILIKE $1`,
      [queryPattern],
    );
    if (Number(result.rows[0]?.waiting ?? '0') >= expectedWaiters) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('no lock waiter appeared');
}

export async function countRows(pool: pg.Pool, table: string, where = 'TRUE'): Promise<number> {
  // 테이블 이름은 이 파일의 테스트 코드가 넘기는 고정 식별자만 쓴다
  const result = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table} WHERE ${where}`);
  return Number(result.rows[0]?.count ?? '0');
}

// 저장소의 packages/db(dist, migrations)를 임시 워크스페이스로 복사한다.
// dist CLI는 자신의 위치에서 위로 올라가며 pnpm-workspace.yaml과 .env를 찾으므로, 개발자의 실제 .env를 건드리지 않고
// .env 처리를 검증할 수 있다. node_modules는 원본 packages/db/node_modules로 연결해 의존성(zod, pg 등)을 해석한다.
export interface SandboxWorkspace {
  readonly root: string;
  readonly cliEntry: (name: 'migrate' | 'seed') => string;
  readonly cleanup: () => Promise<void>;
}

export async function createSandboxWorkspace(options: { readonly extraMigration?: { readonly tag: string; readonly sql: string } } = {}): Promise<SandboxWorkspace> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lcc-db-sandbox-'));
  const dbDir = path.join(root, 'packages', 'db');
  await mkdir(dbDir, { recursive: true });
  await writeFile(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  await cp(path.join(WORKSPACE_ROOT, 'packages', 'db', 'dist'), path.join(dbDir, 'dist'), { recursive: true });
  await cp(path.join(WORKSPACE_ROOT, 'packages', 'db', 'migrations'), path.join(dbDir, 'migrations'), { recursive: true });
  await cp(path.join(WORKSPACE_ROOT, 'packages', 'db', 'package.json'), path.join(dbDir, 'package.json'));
  await symlink(path.join(WORKSPACE_ROOT, 'packages', 'db', 'node_modules'), path.join(dbDir, 'node_modules'), 'dir');

  if (options.extraMigration !== undefined) {
    const journalPath = path.join(dbDir, 'migrations', 'meta', '_journal.json');
    const journal: unknown = JSON.parse(await readFile(journalPath, 'utf8'));
    if (typeof journal !== 'object' || journal === null || !('entries' in journal) || !Array.isArray(journal.entries)) {
      throw new Error('unexpected migration journal format');
    }
    const entries: readonly unknown[] = journal.entries;
    const last = entries.at(-1);
    const lastWhen = typeof last === 'object' && last !== null && 'when' in last && typeof last.when === 'number' ? last.when : 0;
    const added = { idx: entries.length, version: '7', when: lastWhen + 1000, tag: options.extraMigration.tag, breakpoints: true };
    await writeFile(journalPath, JSON.stringify({ ...journal, entries: [...entries, added] }, null, 2));
    await writeFile(path.join(dbDir, 'migrations', `${options.extraMigration.tag}.sql`), options.extraMigration.sql);
  }

  return {
    root,
    cliEntry: (name) => path.join(dbDir, 'dist', 'cli', `${name}.js`),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

// 풀의 쿼리를 가로채는 프록시 (drizzle은 pool.query와 pool.connect()의 client.query를 모두 쓴다).
// 각 문장이 서버로 가기 "직전"에 beforeQuery(sql 텍스트)를 await한다. 던지면 그 문장은 실행되지 않는다.
// 다른 연결로 변경을 커밋하거나(경합 주입), 특정 문장을 실패시키거나(롤백 검증), 문장 앞에서 멈추는(잠금 순서 관찰) 데 쓴다.
export function interceptPoolQueries(real: pg.Pool, beforeQuery: (sql: string) => Promise<void> | void): pg.Pool {
  function queryText(first: unknown): string {
    if (typeof first === 'string') {
      return first;
    }
    if (typeof first === 'object' && first !== null && 'text' in first && typeof first.text === 'string') {
      return first.text;
    }
    return '';
  }
  // 함수 속성은 원래 객체에 묶어서 돌려준다 (프록시를 거쳐도 this가 원본이다)
  function bound(target: object, value: unknown): unknown {
    if (typeof value !== 'function') {
      return value;
    }
    return (...args: unknown[]): unknown => Reflect.apply(value, target, args);
  }
  function guardedQuery(target: object, value: unknown): (...args: unknown[]) => Promise<unknown> {
    return async (...args: unknown[]): Promise<unknown> => {
      await beforeQuery(queryText(args[0]));
      const run = bound(target, value);
      if (typeof run !== 'function') {
        throw new TypeError('query is not a function');
      }
      return Reflect.apply(run, undefined, args);
    };
  }
  function wrapClient(client: pg.PoolClient): pg.PoolClient {
    return new Proxy(client, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        return property === 'query' ? guardedQuery(target, value) : bound(target, value);
      },
    });
  }
  return new Proxy(real, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property);
      if (property === 'connect') {
        return async (): Promise<pg.PoolClient> => wrapClient(await target.connect());
      }
      return property === 'query' ? guardedQuery(target, value) : bound(target, value);
    },
  });
}
