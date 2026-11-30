import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createChatRepository, runMigrations } from '../../src/index.js';
import { insertSessionFixture, startEmptyDatabase } from './support.js';
import type { SessionFixture, TestDatabase } from './support.js';

// 0003까지 적용된 기존 DB에 0004(chat streaming)를 올리는 업그레이드 시나리오 (DB-2):
// 기존 행(complete / failed / streaming)은 그대로이고, 새 CHECK가 모두 검증된 상태(convalidated)로 만들어지며, 부팅 정리 UPDATE가 성공한다.

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '..', '..', 'migrations');

let database: TestDatabase;
let tempDir: string;
let fixture: SessionFixture;

interface MessageSnapshot {
  readonly id: string;
  readonly role: string;
  readonly status: string;
  readonly content: string;
  readonly finish_reason: string | null;
  readonly prompt_tokens: number | null;
  readonly completion_tokens: number | null;
  readonly parent_id: string | null;
}

async function snapshot(): Promise<readonly MessageSnapshot[]> {
  const result = await database.client.pool.query<MessageSnapshot>(
    'SELECT id, role, status, content, finish_reason, prompt_tokens, completion_tokens, parent_id FROM messages ORDER BY created_at, id',
  );
  return result.rows;
}

// 저널을 0000~0003 네 건으로 자른 마이그레이션 폴더 사본 (파일은 저장소 것을 그대로 복사한다)
async function copyUntil0003(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lcc-db-upgrade-'));
  await cp(MIGRATIONS_DIR, dir, { recursive: true });
  const journalPath = path.join(dir, 'meta', '_journal.json');
  const journal: unknown = JSON.parse(await readFile(journalPath, 'utf8'));
  if (typeof journal !== 'object' || journal === null || !('entries' in journal) || !Array.isArray(journal.entries)) {
    throw new Error('unexpected journal format');
  }
  const entries: readonly unknown[] = journal.entries;
  await writeFile(journalPath, JSON.stringify({ ...journal, entries: entries.slice(0, 4) }, null, 2));
  return dir;
}

beforeAll(async () => {
  database = await startEmptyDatabase();
  tempDir = await copyUntil0003();
  await migrate(database.client.db, { migrationsFolder: tempDir });
}, 180_000);

afterAll(async () => {
  await database.stop();
  await rm(tempDir, { recursive: true, force: true });
});

describe('0003 → 0004 업그레이드', () => {
  it('0003 상태에는 0004 객체가 없다 (전제)', async () => {
    const columns = await database.client.pool.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'messages' AND column_name = 'error_code'");
    const tables = await database.client.pool.query("SELECT 1 FROM information_schema.tables WHERE table_name = 'idempotency_keys'");

    expect(columns.rowCount).toBe(0);
    expect(tables.rowCount).toBe(0);
    const applied = await database.client.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations');
    expect(applied.rows[0]?.count).toBe('4');
  });

  it('기존 complete / failed / streaming 행이 있는 DB에 0004를 적용해도 행은 그대로이고 새 CHECK는 모두 검증됨이다', async () => {
    fixture = await insertSessionFixture(database.client.pool);
    const insert = async (id: string, parent: string | null, role: string, status: string, content: string, finishReason: string | null): Promise<void> => {
      await database.client.pool.query(
        `INSERT INTO messages (id, session_id, parent_id, role, status, content, finish_reason, prompt_tokens, completion_tokens)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, fixture.sessionId, parent, role, status, content, finishReason, finishReason === null ? null : 10, finishReason === null ? null : 5],
      );
    };
    const ids = Array.from({ length: 6 }, () => crypto.randomUUID()).sort();
    const [greeting, question, answer, failedQuestion, failedAnswer, streamingAnswer] = ids;
    if (greeting === undefined || question === undefined || answer === undefined || failedQuestion === undefined || failedAnswer === undefined || streamingAnswer === undefined) {
      throw new Error('ids');
    }
    await insert(greeting, null, 'assistant', 'complete', '첫 인사', null);
    await insert(question, greeting, 'user', 'complete', '질문', null);
    await insert(answer, question, 'assistant', 'complete', '응답', 'stop');
    await insert(failedQuestion, answer, 'user', 'complete', '질문 2', null);
    await insert(failedAnswer, failedQuestion, 'assistant', 'failed', '부분', null);
    await insert(streamingAnswer, failedQuestion, 'assistant', 'streaming', '', null);
    const before = await snapshot();
    expect(before).toHaveLength(6);

    await runMigrations(database.client.db);

    expect(await snapshot()).toEqual(before);
    const errorCodes = await database.client.pool.query<{ error_code: string | null }>('SELECT error_code FROM messages');
    expect(errorCodes.rows.every((row) => row.error_code === null)).toBe(true);
    const checks = await database.client.pool.query<{ conname: string; convalidated: boolean }>(
      `SELECT conname, convalidated FROM pg_constraint
        WHERE contype = 'c' AND conname = ANY ($1::text[]) ORDER BY conname`,
      [
        [
          'messages_error_code_check',
          'messages_error_code_status_check',
          'messages_finish_reason_check',
          'messages_finish_reason_status_check',
          'idempotency_keys_key_check',
          'idempotency_keys_request_hash_check',
        ],
      ],
    );
    expect(checks.rows).toEqual([
      { conname: 'idempotency_keys_key_check', convalidated: true },
      { conname: 'idempotency_keys_request_hash_check', convalidated: true },
      { conname: 'messages_error_code_check', convalidated: true },
      { conname: 'messages_error_code_status_check', convalidated: true },
      { conname: 'messages_finish_reason_check', convalidated: true },
      { conname: 'messages_finish_reason_status_check', convalidated: true },
    ]);
    const applied = await database.client.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations');
    expect(applied.rows[0]?.count).toBe('5');
  });

  it('0004 적용 직후 부팅 정리 UPDATE가 성공하고 streaming 행만 failed(interrupted)가 된다 (기존 failed/complete 행은 그대로)', async () => {
    const chat = createChatRepository(database.client.db);
    const before = await snapshot();

    const count = await chat.failOrphanedGenerations();

    expect(count).toBe(1);
    const after = await snapshot();
    const changed = after.filter((row, index) => JSON.stringify(row) !== JSON.stringify(before[index]));
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ role: 'assistant', content: '' });
    const swept = await database.client.pool.query<{ status: string; error_code: string | null }>("SELECT status, error_code FROM messages WHERE content = '' AND role = 'assistant'");
    expect(swept.rows).toEqual([{ status: 'failed', error_code: 'interrupted' }]);
    const failedKept = await database.client.pool.query<{ error_code: string | null }>("SELECT error_code FROM messages WHERE content = '부분'");
    expect(failedKept.rows).toEqual([{ error_code: null }]);
  });

  it('업그레이드된 DB에서도 새 제약이 동작한다 (잘못된 finish_reason 거부)', async () => {
    const bad = await database.client.pool.query("UPDATE messages SET finish_reason = 'stop' WHERE status = 'failed'").then(
      () => 'ok',
      (error: unknown) => (error instanceof Error && 'code' in error ? String(error.code) : 'unknown'),
    );

    expect(bad).toBe('23514');
  });
});
