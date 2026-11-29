import { CharacterIdSchema, UserIdSchema } from '@lcc/shared';
import type { CharacterContent, CharacterId, UserId } from '@lcc/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { computePromptHash, createCharacterRepository, createPersonaRepository } from '../../src/index.js';
import type { CharacterRecord, CharacterRepository } from '../../src/index.js';
import * as schema from '../../src/schema/index.js';
import {
  countRows,
  insertSession,
  insertUser,
  resetData,
  startMigratedDatabase,
} from './support.js';
import type { TestDatabase } from './support.js';

// 캐릭터 저장소(Drizzle) 통합 테스트 (AC1~AC5, AC7~AC10, AC13, AC14):
// CRUD, 원자적 생성, 발행의 두 문장 잠금(EvalPlanQual), 병렬 발행, 삭제/이름 변경과의 경합, 대화 수, 정렬

let database: TestDatabase;
let repository: CharacterRepository;

function pool(): pg.Pool {
  return database.client.pool;
}

beforeAll(async () => {
  database = await startMigratedDatabase();
  repository = createCharacterRepository(database.client.db);
});

afterAll(async () => {
  await database.stop();
});

beforeEach(async () => {
  await resetData(pool());
});

async function newOwner(name = 'example-owner'): Promise<UserId> {
  return UserIdSchema.parse(await insertUser(pool(), name));
}

function content(overrides: Partial<CharacterContent> = {}): CharacterContent {
  return {
    description: '예시 설명',
    personality: '예시 성격',
    scenario: '예시 시나리오',
    greeting: '예시 첫 인사',
    alternateGreetings: ['예시 대체 인사 1', '예시 대체 인사 2'],
    exampleDialogs: ['{{user}}: 안녕\n{{char}}: 반가워요'],
    systemPrompt: '예시 시스템 프롬프트',
    postHistoryInstructions: '예시 지시',
    lang: 'ko',
    ...overrides,
  };
}

async function mustCreate(owner: UserId, name = '예시 캐릭터', overrides: Partial<CharacterContent> = {}): Promise<CharacterRecord> {
  return repository.create(owner, { name, content: content(overrides) });
}

async function mustPublish(
  owner: UserId,
  id: CharacterId,
  base: number,
  overrides: Partial<CharacterContent> = {},
): Promise<CharacterRecord> {
  const result = await repository.publishVersion(owner, id, base, content(overrides));
  if (!result.ok) {
    throw new Error(`publish failed: ${result.error.kind}`);
  }
  return result.value;
}

interface VersionRow {
  readonly id: string;
  readonly version_no: number;
  readonly lang: string;
  readonly description: string;
  readonly prompt_hash: string;
  readonly creator_notes: unknown;
  readonly source_card: unknown;
  readonly created_at: Date;
}

async function versionRows(characterId: string): Promise<readonly VersionRow[]> {
  const result = await pool().query<VersionRow>(
    'SELECT id, version_no, lang, description, prompt_hash, creator_notes, source_card, created_at FROM character_versions WHERE character_id = $1 ORDER BY version_no',
    [characterId],
  );
  return result.rows;
}

interface CharacterRow {
  readonly name: string;
  readonly visibility: string;
  readonly current_version_id: string | null;
  readonly updated_at: Date;
  readonly deleted_at: Date | null;
}

async function characterRow(id: string): Promise<CharacterRow> {
  const result = await pool().query<CharacterRow>(
    'SELECT name, visibility, current_version_id, updated_at, deleted_at FROM characters WHERE id = $1',
    [id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('character row missing');
  }
  return row;
}

// 대여한 연결을 풀에 돌려주기 전에 열린 트랜잭션을 롤백한다. 단언이 COMMIT/ROLLBACK 전에 던져도 잠금과
// 열린(또는 중단된) 트랜잭션이 풀에 남아 다음 테스트를 오염시키지 않게 한다. 이미 끝난 트랜잭션이면 ROLLBACK은 경고만 낸다.
async function releaseClient(client: pg.PoolClient): Promise<void> {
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

// 다른 연결이 characters 행 잠금을 기다리는 상태가 될 때까지 기다린다 (최대 10초)
async function waitForLockWaiter(): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const result = await pool().query<{ waiting: string }>(
      `SELECT count(*)::text AS waiting FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`,
    );
    if (Number(result.rows[0]?.waiting ?? '0') > 0) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('no lock waiter appeared');
}

describe('create (AC1)', () => {
  it('캐릭터 1행 + 버전 1 1행을 만들고 current_version_id를 설정한다 (visibility private)', async () => {
    const owner = await newOwner();

    const created = await mustCreate(owner, '예시 캐릭터', { lang: 'en' });

    expect(created.name).toBe('예시 캐릭터');
    expect(created.sessionCount).toBe(0);
    expect(created.createdAt).toBeInstanceOf(Date);
    expect(created.updatedAt).toBeInstanceOf(Date);
    expect(created.currentVersion).toMatchObject({
      versionNo: 1,
      lang: 'en',
      description: '예시 설명',
      personality: '예시 성격',
      scenario: '예시 시나리오',
      greeting: '예시 첫 인사',
      alternateGreetings: ['예시 대체 인사 1', '예시 대체 인사 2'],
      exampleDialogs: ['{{user}}: 안녕\n{{char}}: 반가워요'],
      systemPrompt: '예시 시스템 프롬프트',
      postHistoryInstructions: '예시 지시',
    });
    expect(await countRows(pool(), 'characters')).toBe(1);
    expect(await countRows(pool(), 'character_versions')).toBe(1);
    const row = await characterRow(created.id);
    expect(row.current_version_id).toBe(created.currentVersion.id);
    expect(row.visibility).toBe('private');
    expect(row.deleted_at).toBeNull();
  });

  it('버전 행에 prompt_hash가 저장되고 creator_notes/source_card는 null이다 (AC13)', async () => {
    const owner = await newOwner();

    const created = await mustCreate(owner);

    const [version] = await versionRows(created.id);
    expect(version?.prompt_hash).toBe(computePromptHash(content()));
    expect(version?.creator_notes).toBeNull();
    expect(version?.source_card).toBeNull();
    expect(version?.version_no).toBe(1);
  });

  it('빈 내용과 빈 목록, 유니코드/이모지/줄바꿈을 그대로 저장한다', async () => {
    const owner = await newOwner();
    const empty = await mustCreate(owner, 'a', {
      description: '',
      personality: '',
      scenario: '',
      greeting: '',
      alternateGreetings: [],
      exampleDialogs: [],
      systemPrompt: '',
      postHistoryInstructions: '',
    });
    const rich = await mustCreate(owner, 'b😀', {
      description: '  앞뒤 공백\n줄바꿈 😀 \\ "인용" ',
      alternateGreetings: ['日本語', '😀'],
      lang: 'ja',
    });

    expect(empty.currentVersion.alternateGreetings).toEqual([]);
    expect(empty.currentVersion.exampleDialogs).toEqual([]);
    expect(empty.currentVersion.description).toBe('');
    const reread = await repository.get(owner, rich.id);
    expect(reread.ok && reread.value.currentVersion.description).toBe('  앞뒤 공백\n줄바꿈 😀 \\ "인용" ');
    expect(reread.ok && reread.value.currentVersion.alternateGreetings).toEqual(['日本語', '😀']);
    expect(reread.ok && reread.value.name).toBe('b😀');
  });

  it('이름이 같은 캐릭터도 만들 수 있다', async () => {
    const owner = await newOwner();

    await mustCreate(owner, '같은 이름');
    await mustCreate(owner, '같은 이름');

    expect(await repository.list(owner)).toHaveLength(2);
  });
});

describe('create 원자성 (AC2)', () => {
  it('버전 INSERT가 실패하면 캐릭터 행도 남지 않는다 (NUL 문자 -> 22021)', async () => {
    const owner = await newOwner();

    await expect(mustCreate(owner, '실패해야 함', { description: '나쁜\u0000문자' })).rejects.toThrow();

    expect(await countRows(pool(), 'characters')).toBe(0);
    expect(await countRows(pool(), 'character_versions')).toBe(0);
  });

  it('current_version_id UPDATE가 실패하면 캐릭터와 버전 INSERT도 모두 롤백된다 (강제 트리거)', async () => {
    const owner = await newOwner();
    await pool().query(`
      CREATE FUNCTION test_forced_character_update_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.name = 'fail-on-update' THEN RAISE EXCEPTION 'forced failure'; END IF;
        RETURN NEW;
      END $$`);
    await pool().query(
      'CREATE TRIGGER test_forced_character_update_failure BEFORE UPDATE ON characters FOR EACH ROW EXECUTE FUNCTION test_forced_character_update_failure()',
    );
    try {
      await expect(mustCreate(owner, 'fail-on-update')).rejects.toThrow();

      expect(await countRows(pool(), 'characters')).toBe(0);
      expect(await countRows(pool(), 'character_versions')).toBe(0);
    } finally {
      await pool().query('DROP TRIGGER test_forced_character_update_failure ON characters');
      await pool().query('DROP FUNCTION test_forced_character_update_failure()');
    }

    const ok = await mustCreate(owner, 'after-failure');
    expect(ok.currentVersion.versionNo).toBe(1);
  });

  it('실패 뒤에도 같은 연결 풀에서 정상 생성이 계속 된다', async () => {
    const owner = await newOwner();
    for (let round = 0; round < 3; round += 1) {
      await expect(mustCreate(owner, 'x', { personality: '\u0000' })).rejects.toThrow();
    }

    await mustCreate(owner, 'ok');

    expect(await countRows(pool(), 'characters')).toBe(1);
    expect(await countRows(pool(), 'character_versions')).toBe(1);
  });
});

describe('get / 소유자 스코프', () => {
  it('없는 ID와 다른 소유자의 캐릭터는 not_found다', async () => {
    const owner = await newOwner('example-owner-a');
    const other = await newOwner('example-owner-b');
    const created = await mustCreate(owner);

    const missing = await repository.get(owner, CharacterIdSchema.parse('00000000-0000-4000-8000-000000000000'));
    const foreign = await repository.get(other, created.id);

    expect(missing).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(foreign).toEqual({ ok: false, error: { kind: 'not_found' } });
  });

  it('다른 소유자는 발행/이름 변경/삭제도 할 수 없고 데이터가 바뀌지 않는다', async () => {
    const owner = await newOwner('example-owner-a');
    const other = await newOwner('example-owner-b');
    const created = await mustCreate(owner);

    expect(await repository.publishVersion(other, created.id, 1, content())).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await repository.rename(other, created.id, '탈취')).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await repository.remove(other, created.id)).toEqual({ ok: false, error: { kind: 'not_found' } });

    const row = await characterRow(created.id);
    expect(row.name).toBe('예시 캐릭터');
    expect(row.deleted_at).toBeNull();
    expect(await versionRows(created.id)).toHaveLength(1);
  });
});

describe('publishVersion (AC3, AC4)', () => {
  it('base가 현재 버전과 같으면 base+1 버전을 만들고 포인터를 옮기며 updated_at이 증가한다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const rowBefore = await characterRow(created.id);
    const [v1Before] = await versionRows(created.id);

    const published = await mustPublish(owner, created.id, 1, { description: '두 번째 설명', lang: 'ja' });

    expect(published.currentVersion).toMatchObject({ versionNo: 2, description: '두 번째 설명', lang: 'ja' });
    expect(published.currentVersion.id).not.toBe(created.currentVersion.id);
    expect(published.name).toBe('예시 캐릭터');
    expect(published.updatedAt.getTime()).toBeGreaterThan(rowBefore.updated_at.getTime());
    const rowAfter = await characterRow(created.id);
    expect(rowAfter.current_version_id).toBe(published.currentVersion.id);
    const versions = await versionRows(created.id);
    expect(versions.map((v) => v.version_no)).toEqual([1, 2]);
    // 이전 버전 행은 그대로다 (불변)
    expect(versions[0]).toEqual(v1Before);
    expect(versions[1]?.prompt_hash).toBe(computePromptHash(content({ description: '두 번째 설명', lang: 'ja' })));
    expect(versions[1]?.prompt_hash).not.toBe(versions[0]?.prompt_hash);
  });

  it('연속 발행은 버전 번호가 1씩 늘어난다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);

    for (let base = 1; base <= 4; base += 1) {
      const record = await mustPublish(owner, created.id, base, { description: `설명 ${String(base)}` });
      expect(record.currentVersion.versionNo).toBe(base + 1);
    }

    expect((await versionRows(created.id)).map((v) => v.version_no)).toEqual([1, 2, 3, 4, 5]);
  });

  it('base가 현재보다 낮거나 높으면 version_conflict이고 아무것도 저장하지 않는다 (AC4)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    await mustPublish(owner, created.id, 1);
    const rowBefore = await characterRow(created.id);

    const stale = await repository.publishVersion(owner, created.id, 1, content({ description: '낡은 기준' }));
    const ahead = await repository.publishVersion(owner, created.id, 3, content({ description: '앞선 기준' }));

    expect(stale).toEqual({ ok: false, error: { kind: 'version_conflict' } });
    expect(ahead).toEqual({ ok: false, error: { kind: 'version_conflict' } });
    expect(await versionRows(created.id)).toHaveLength(2);
    expect(await characterRow(created.id)).toEqual(rowBefore);
  });

  it('없는 캐릭터와 삭제된 캐릭터는 not_found다 (version_conflict가 아니다)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    await repository.remove(owner, created.id);

    const afterDelete = await repository.publishVersion(owner, created.id, 1, content());
    const missing = await repository.publishVersion(owner, CharacterIdSchema.parse('00000000-0000-4000-8000-000000000000'), 1, content());

    expect(afterDelete).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(missing).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await versionRows(created.id)).toHaveLength(1);
  });

  it('current_version_id가 null인 캐릭터는 불변식 오류로 거부한다 (404/409로 위장하지 않는다)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    await pool().query('UPDATE characters SET current_version_id = NULL WHERE id = $1', [created.id]);

    await expect(repository.publishVersion(owner, created.id, 1, content())).rejects.toThrow(/no current version/);
    expect(await versionRows(created.id)).toHaveLength(1);
  });

  it('(character_id, version_no) 고유 제약 위반(23505)은 version_conflict로 바뀐다 (방어 경로)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    // 현재 포인터는 v1을 가리키지만 v2 행이 이미 있는 비정상 상태를 만든다
    await pool().query(
      "INSERT INTO character_versions (character_id, version_no, lang, prompt_hash) VALUES ($1, 2, 'ko', 'orphan-hash')",
      [created.id],
    );

    const result = await repository.publishVersion(owner, created.id, 1, content());

    expect(result).toEqual({ ok: false, error: { kind: 'version_conflict' } });
    expect(await versionRows(created.id)).toHaveLength(2);
    expect((await characterRow(created.id)).current_version_id).toBe(created.currentVersion.id);
  });
});

describe('publishVersion 잠금 (두 문장 FOR NO KEY UPDATE, EvalPlanQual)', () => {
  // 다른 트랜잭션이 characters 행을 잠근 채 새 버전을 발행(커밋 전)하게 하고, 그 사이 도착한 낡은 base의 발행이
  // 잠금 해제 뒤 404(조인된 FOR UPDATE의 재평가 탈락)가 아니라 409(version_conflict)가 되는지 확인한다.
  it('다른 발행이 먼저 커밋되면 대기하던 낡은 base 발행은 not_found가 아니라 version_conflict다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR UPDATE', [created.id]);
      const inserted = await holder.query<{ id: string }>(
        "INSERT INTO character_versions (character_id, version_no, lang, prompt_hash) VALUES ($1, 2, 'ko', 'concurrent-hash') RETURNING id",
        [created.id],
      );
      await holder.query('UPDATE characters SET current_version_id = $2, updated_at = now() WHERE id = $1', [created.id, inserted.rows[0]?.id]);

      const waiting = repository.publishVersion(owner, created.id, 1, content({ description: '대기하던 발행' }));
      await waitForLockWaiter();
      await holder.query('COMMIT');
      const result = await waiting;

      expect(result).toEqual({ ok: false, error: { kind: 'version_conflict' } });
    } finally {
      await releaseClient(holder);
    }
    expect(await versionRows(created.id)).toHaveLength(2);
  });

  it('잠금 대기 뒤 커밋된 현재 버전과 base가 같으면 그 위에 발행한다 (새 스냅샷으로 버전 번호를 읽는다)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR UPDATE', [created.id]);
      const inserted = await holder.query<{ id: string }>(
        "INSERT INTO character_versions (character_id, version_no, lang, prompt_hash) VALUES ($1, 2, 'ko', 'concurrent-hash') RETURNING id",
        [created.id],
      );
      await holder.query('UPDATE characters SET current_version_id = $2, updated_at = now() WHERE id = $1', [created.id, inserted.rows[0]?.id]);

      const waiting = repository.publishVersion(owner, created.id, 2, content({ description: '버전 3' }));
      await waitForLockWaiter();
      await holder.query('COMMIT');
      const result = await waiting;

      expect(result.ok && result.value.currentVersion.versionNo).toBe(3);
    } finally {
      await releaseClient(holder);
    }
    expect((await versionRows(created.id)).map((v) => v.version_no)).toEqual([1, 2, 3]);
  });

  it('잠금을 기다리는 동안 캐릭터가 삭제되면 not_found다 (500 아님)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('UPDATE characters SET deleted_at = now(), updated_at = now() WHERE id = $1', [created.id]);

      const waiting = repository.publishVersion(owner, created.id, 1, content());
      await waitForLockWaiter();
      await holder.query('COMMIT');
      const result = await waiting;

      expect(result).toEqual({ ok: false, error: { kind: 'not_found' } });
    } finally {
      await releaseClient(holder);
    }
    expect(await versionRows(created.id)).toHaveLength(1);
  });

  it('잠금을 기다리는 동안 이름만 바뀌면(PATCH) 같은 base의 발행은 성공한다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query("UPDATE characters SET name = '바뀐 이름', updated_at = now() WHERE id = $1", [created.id]);

      const waiting = repository.publishVersion(owner, created.id, 1, content({ description: '새 설명' }));
      await waitForLockWaiter();
      await holder.query('COMMIT');
      const result = await waiting;

      expect(result.ok && result.value.currentVersion.versionNo).toBe(2);
      expect(result.ok && result.value.name).toBe('바뀐 이름');
    } finally {
      await releaseClient(holder);
    }
  });
});

// 발행이 characters 행을 잡는 잠금 모드는 FOR NO KEY UPDATE이다. 자식 행 INSERT의 FK 검사(FOR KEY SHARE)와 충돌하지 않아야
// 발행 중에도 새 대화 세션을 시작할 수 있다. 막히면 lock_timeout으로 즉시 실패(55P03)하게 해 테스트가 멈추지 않게 한다.
describe('publishVersion 잠금 모드 (자식 행 INSERT 비차단)', () => {
  const LOCK_TIMEOUT_MS = 1_500;
  const LOCK_NOT_AVAILABLE = '55P03';

  // lock_timeout을 건 별도 트랜잭션으로 자식 행(chat_sessions)을 삽입한다. 막히면 55P03으로 실패한다.
  async function insertSessionWithLockTimeout(owner: UserId, characterId: CharacterId, versionId: string): Promise<void> {
    const client = await pool().connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL lock_timeout = '${String(LOCK_TIMEOUT_MS)}ms'`);
      await client.query(
        "INSERT INTO chat_sessions (owner_id, character_id, character_version_id, model_profile_id) VALUES ($1, $2, $3, 'qwen3-8b')",
        [owner, characterId, versionId],
      );
      await client.query('COMMIT');
    } finally {
      await releaseClient(client);
    }
  }

  it('발행이 characters 행 잠금을 쥐고 있어도(FOR NO KEY UPDATE) 그 캐릭터를 가리키는 chat_sessions INSERT는 막히지 않는다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR NO KEY UPDATE', [created.id]);

      const startedAt = Date.now();
      await insertSessionWithLockTimeout(owner, created.id, created.currentVersion.id);

      expect(Date.now() - startedAt).toBeLessThan(LOCK_TIMEOUT_MS);
      expect(await countRows(pool(), 'chat_sessions', `character_id = '${created.id}'`)).toBe(1);
      await holder.query('COMMIT');
    } finally {
      await releaseClient(holder);
    }
  });

  // 발행이 실제로 내보내는 SQL 텍스트를 기록한다 (drizzle logger). 잠금 모드가 바뀌면 이 테스트가 실패한다.
  it('발행의 characters 잠금 SELECT는 FOR NO KEY UPDATE이고 FOR UPDATE는 쓰지 않는다 (실제 SQL 텍스트)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const statements: string[] = [];
    const recordingDb = drizzle({
      client: pool(),
      schema,
      logger: {
        logQuery: (query: string): void => {
          statements.push(query);
        },
      },
    });
    const recordingRepository = createCharacterRepository(recordingDb);

    const result = await recordingRepository.publishVersion(owner, created.id, 1, content({ description: '잠금 모드 확인' }));

    expect(result.ok).toBe(true);
    const lockingSelects = statements.filter((statement) => /\bfor (no key )?update\b/i.test(statement));
    expect(lockingSelects).toHaveLength(1);
    expect(lockingSelects[0]).toMatch(/from "characters"/i);
    expect(lockingSelects[0]).toMatch(/\bfor no key update\b/i);
    expect(lockingSelects[0]).not.toMatch(/\bfor update\b/i);
  });

  // 발행 자신이 잠금을 쥔 채 멈춘 상태를 만든다: 다른 트랜잭션이 (character_id, version_no=2) 행을 커밋 전에 넣어 두면
  // 발행은 characters 잠금(1번 문장)을 잡은 뒤 새 버전 INSERT에서 고유 인덱스 대기로 멈춘다.
  // 이때 자식 행 INSERT가 막히지 않아야 한다. 발행이 FOR UPDATE를 쓰면 FK 검사(FOR KEY SHARE)와 충돌해 55P03으로 실패한다.
  it('발행 자신이 characters 잠금을 쥔 채 멈춰 있어도 chat_sessions INSERT는 막히지 않고, 풀리면 발행이 성공한다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const blocker = await pool().connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query(
        "INSERT INTO character_versions (character_id, version_no, lang, prompt_hash) VALUES ($1, 2, 'ko', 'blocker-hash')",
        [created.id],
      );

      const publishing = repository.publishVersion(owner, created.id, 1, content({ description: '멈춰 있던 발행' }));
      await waitForLockWaiter();

      // 발행은 characters 잠금을 쥔 채 대기 중이다 (같은 행 FOR NO KEY UPDATE 보유자 = 발행의 백엔드)
      const startedAt = Date.now();
      await insertSessionWithLockTimeout(owner, created.id, created.currentVersion.id);
      expect(Date.now() - startedAt).toBeLessThan(LOCK_TIMEOUT_MS);
      expect(await countRows(pool(), 'chat_sessions', `character_id = '${created.id}'`)).toBe(1);

      await blocker.query('ROLLBACK');
      const result = await publishing;
      expect(result.ok && result.value.currentVersion.versionNo).toBe(2);
    } finally {
      await releaseClient(blocker);
    }
  });

  it('실제 발행이 다른 발행의 잠금을 기다리는 동안에도 자식 행 INSERT는 막히지 않고, 잠금이 풀리면 발행이 성공한다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR NO KEY UPDATE', [created.id]);
      const waiting = repository.publishVersion(owner, created.id, 1, content({ description: '대기하던 발행' }));
      await waitForLockWaiter();

      // 발행(두 번째)은 잠금 대기 중이다. 그 사이 새 대화 세션은 시작할 수 있다.
      await insertSessionWithLockTimeout(owner, created.id, created.currentVersion.id);
      expect(await countRows(pool(), 'chat_sessions', `character_id = '${created.id}'`)).toBe(1);

      await holder.query('COMMIT');
      const result = await waiting;
      expect(result.ok && result.value.currentVersion.versionNo).toBe(2);
    } finally {
      await releaseClient(holder);
    }
  });

  it('발행이 쥔 잠금 동안 같은 캐릭터의 character_versions 행 INSERT(FK 검사)도 막히지 않는다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const holder = await pool().connect();
    const writer = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR NO KEY UPDATE', [created.id]);

      await writer.query('BEGIN');
      await writer.query(`SET LOCAL lock_timeout = '${String(LOCK_TIMEOUT_MS)}ms'`);
      await writer.query("INSERT INTO character_versions (character_id, version_no, lang, prompt_hash) VALUES ($1, 99, 'ko', 'example-hash')", [created.id]);
      await writer.query('ROLLBACK');
      await holder.query('COMMIT');
    } finally {
      await releaseClient(writer);
      await releaseClient(holder);
    }
  });

  it('대조군: 더 강한 FOR UPDATE를 쥐면 같은 INSERT가 lock_timeout으로 실패한다 (이 테스트들이 잠금 모드를 실제로 구분한다)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR UPDATE', [created.id]);

      await expect(insertSessionWithLockTimeout(owner, created.id, created.currentVersion.id)).rejects.toMatchObject({ code: LOCK_NOT_AVAILABLE });

      await holder.query('ROLLBACK');
    } finally {
      await releaseClient(holder);
    }
    expect(await countRows(pool(), 'chat_sessions', `character_id = '${created.id}'`)).toBe(0);
  });

  it('발행끼리는 여전히 직렬화된다: NO KEY UPDATE 보유 중 두 번째 발행은 잠금을 기다린다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR NO KEY UPDATE', [created.id]);

      const waiting = repository.publishVersion(owner, created.id, 1, content({ description: '직렬화 확인' }));
      await waitForLockWaiter();
      await holder.query('COMMIT');

      const result = await waiting;
      expect(result.ok).toBe(true);
    } finally {
      await releaseClient(holder);
    }
    expect(await versionRows(created.id)).toHaveLength(2);
  });
});

describe('동시성', () => {
  it('같은 base로 20개를 동시에 발행하면 정확히 1개 성공, 19개 version_conflict이고 오류가 없다 (AC5)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_unused, index) => repository.publishVersion(owner, created.id, 1, content({ description: `동시 ${String(index)}` }))),
    );

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    const settled = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    expect(settled.filter((result) => result.ok)).toHaveLength(1);
    const failures = settled.flatMap((result) => (result.ok ? [] : [result.error.kind]));
    expect(failures).toHaveLength(19);
    expect(new Set(failures)).toEqual(new Set(['version_conflict']));
    const versions = await versionRows(created.id);
    expect(versions.map((v) => v.version_no)).toEqual([1, 2]);
    const winner = settled.find((result) => result.ok);
    expect((await characterRow(created.id)).current_version_id).toBe(winner?.ok ? winner.value.currentVersion.id : undefined);
  });

  it('여러 클라이언트가 충돌 시 다시 읽고 재시도하며 번갈아 발행해도 버전 번호가 빈틈없이 이어진다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const clients = 6;
    const publishesPerClient = 3;

    async function publishWithRetry(label: string): Promise<number> {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        const current = await repository.get(owner, created.id);
        if (!current.ok) {
          throw new Error('character vanished');
        }
        const result = await repository.publishVersion(owner, created.id, current.value.currentVersion.versionNo, content({ description: label }));
        if (result.ok) {
          return result.value.currentVersion.versionNo;
        }
        if (result.error.kind !== 'version_conflict') {
          throw new Error(result.error.kind);
        }
      }
      throw new Error('too many conflicts');
    }

    const outcomes = await Promise.all(
      Array.from({ length: clients }, async (_unused, client) => {
        const numbers: number[] = [];
        for (let round = 0; round < publishesPerClient; round += 1) {
          numbers.push(await publishWithRetry(`c${String(client)}-r${String(round)}`));
        }
        return numbers;
      }),
    );

    const all = outcomes.flat().sort((a, b) => a - b);
    const total = clients * publishesPerClient;
    // 성공한 발행이 받은 버전 번호는 서로 겹치지 않고 2..total+1을 모두 채운다
    expect(all).toEqual(Array.from({ length: total }, (_unused, index) => index + 2));
    expect((await versionRows(created.id)).map((v) => v.version_no)).toEqual(Array.from({ length: total + 1 }, (_unused, index) => index + 1));
  });

  it('발행과 삭제가 경합해도 오류가 없고 발행은 성공하거나 not_found다 (500 없음)', async () => {
    const owner = await newOwner();
    let publishedBeforeDelete = 0;
    let notFound = 0;

    for (let round = 0; round < 25; round += 1) {
      const created = await mustCreate(owner, `race-${String(round)}`);

      const results = await Promise.allSettled([
        repository.publishVersion(owner, created.id, 1, content({ description: `경합 ${String(round)}` })),
        repository.remove(owner, created.id),
        repository.publishVersion(owner, created.id, 1, content()),
      ]);

      expect(results.map((result) => result.status), `round ${String(round)}`).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
      const publishes = [results[0], results[2]].flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
      for (const publish of publishes) {
        if (publish.ok) {
          publishedBeforeDelete += 1;
        } else {
          expect(['not_found', 'version_conflict']).toContain(publish.error.kind);
          notFound += publish.error.kind === 'not_found' ? 1 : 0;
        }
      }
      const removed = results[1];
      expect(removed.status === 'fulfilled' && removed.value.ok).toBe(true);
      // 삭제 뒤에는 어떤 경우에도 조회되지 않고 버전은 연속된다
      expect((await repository.get(owner, created.id)).ok).toBe(false);
      const versions = await versionRows(created.id);
      expect(versions.map((v) => v.version_no)).toEqual(Array.from({ length: versions.length }, (_unused, index) => index + 1));
      expect(versions.length).toBeLessThanOrEqual(2);
    }

    expect(publishedBeforeDelete + notFound).toBeGreaterThan(0);
  });

  it('발행과 이름 변경은 서로 막지 않고 둘 다 성공한다', async () => {
    const owner = await newOwner();

    for (let round = 0; round < 10; round += 1) {
      const created = await mustCreate(owner, `원래-${String(round)}`);

      const [renamed, published] = await Promise.all([
        repository.rename(owner, created.id, `새 이름-${String(round)}`),
        repository.publishVersion(owner, created.id, 1, content({ description: `발행 ${String(round)}` })),
      ]);

      expect(renamed.ok).toBe(true);
      expect(published.ok).toBe(true);
      const final = await repository.get(owner, created.id);
      expect(final.ok && final.value.name).toBe(`새 이름-${String(round)}`);
      expect(final.ok && final.value.currentVersion).toMatchObject({ versionNo: 2, description: `발행 ${String(round)}` });
    }
  });

  it('같은 캐릭터를 동시에 삭제하면 정확히 하나만 성공하고 나머지는 not_found다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);

    const results = await Promise.all(Array.from({ length: 8 }, () => repository.remove(owner, created.id)));

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(7);
  });
});

describe('rename (AC7)', () => {
  it('이름만 바꾸고 버전을 만들지 않으며 updated_at이 증가한다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const rowBefore = await characterRow(created.id);

    const result = await repository.rename(owner, created.id, '새 이름');

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.name).toBe('새 이름');
      expect(result.value.currentVersion).toEqual(created.currentVersion);
      expect(result.value.updatedAt.getTime()).toBeGreaterThan(rowBefore.updated_at.getTime());
    }
    expect(await versionRows(created.id)).toHaveLength(1);
    expect((await characterRow(created.id)).current_version_id).toBe(created.currentVersion.id);
  });

  it('없는 캐릭터와 삭제된 캐릭터는 not_found다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    await repository.remove(owner, created.id);

    expect(await repository.rename(owner, created.id, 'x')).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await repository.rename(owner, CharacterIdSchema.parse('00000000-0000-4000-8000-000000000000'), 'x')).toEqual({
      ok: false,
      error: { kind: 'not_found' },
    });
    expect((await characterRow(created.id)).name).toBe('예시 캐릭터');
  });
});

describe('remove / soft delete (AC8)', () => {
  it('deleted_at을 설정하고 버전과 대화 행은 그대로 둔다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    await mustPublish(owner, created.id, 1);
    const sessionId = await insertSession(pool(), owner, created.id, created.currentVersion.id);

    const removed = await repository.remove(owner, created.id);

    expect(removed).toEqual({ ok: true, value: undefined });
    expect((await characterRow(created.id)).deleted_at).toBeInstanceOf(Date);
    expect(await versionRows(created.id)).toHaveLength(2);
    expect(await countRows(pool(), 'chat_sessions', `id = '${sessionId}' AND deleted_at IS NULL`)).toBe(1);
    expect(await repository.get(owner, created.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect((await repository.list(owner)).map((item) => item.id)).not.toContain(created.id);
  });

  it('두 번째 삭제와 삭제 뒤 모든 작업은 not_found다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    await repository.remove(owner, created.id);

    expect(await repository.remove(owner, created.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await repository.get(owner, created.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await repository.rename(owner, created.id, 'x')).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await repository.publishVersion(owner, created.id, 1, content())).toEqual({ ok: false, error: { kind: 'not_found' } });
  });
});

describe('sessionCount (AC9, AC10)', () => {
  it('chat_sessions를 직접 넣으면 삭제되지 않은 대화만 센다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    const other = await mustCreate(owner, '다른 캐릭터');
    await insertSession(pool(), owner, created.id, created.currentVersion.id);
    await insertSession(pool(), owner, created.id, created.currentVersion.id);
    const deletedSession = await insertSession(pool(), owner, created.id, created.currentVersion.id);
    await pool().query('UPDATE chat_sessions SET deleted_at = now() WHERE id = $1', [deletedSession]);
    await insertSession(pool(), owner, other.id, other.currentVersion.id);

    const got = await repository.get(owner, created.id);
    const otherGot = await repository.get(owner, other.id);

    expect(got.ok && got.value.sessionCount).toBe(2);
    expect(otherGot.ok && otherGot.value.sessionCount).toBe(1);
  });

  it('create/rename/publish 응답의 sessionCount도 같은 규칙이다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    expect(created.sessionCount).toBe(0);
    await insertSession(pool(), owner, created.id, created.currentVersion.id);

    const renamed = await repository.rename(owner, created.id, '이름');
    const published = await mustPublish(owner, created.id, 1);

    expect(renamed.ok && renamed.value.sessionCount).toBe(1);
    expect(published.sessionCount).toBe(1);
  });

  it('발행 뒤에도 이전 버전에 고정된 대화가 계속 센다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner);
    await insertSession(pool(), owner, created.id, created.currentVersion.id);

    await mustPublish(owner, created.id, 1);

    const got = await repository.get(owner, created.id);
    expect(got.ok && got.value.sessionCount).toBe(1);
  });

  it('삭제된 캐릭터의 대화는 페르소나 sessionCount에서 제외된다 (조인 기반 숨김, chat_sessions는 그대로)', async () => {
    const owner = await newOwner();
    const personas = createPersonaRepository(database.client.db);
    const persona = await personas.create(owner, { name: '예시 페르소나', description: '', isDefault: false });
    if (!persona.ok) {
      throw new Error('persona create failed');
    }
    const kept = await mustCreate(owner, '유지');
    const deleted = await mustCreate(owner, '삭제될 캐릭터');
    const keptSession = await insertSession(pool(), owner, kept.id, kept.currentVersion.id);
    const deletedSession = await insertSession(pool(), owner, deleted.id, deleted.currentVersion.id);
    await pool().query('UPDATE chat_sessions SET persona_id = $1 WHERE id = ANY($2::uuid[])', [persona.value.id, [keptSession, deletedSession]]);
    const countOf = async (): Promise<number | undefined> => (await personas.list(owner)).find((item) => item.id === persona.value.id)?.sessionCount;
    expect(await countOf()).toBe(2);

    await repository.remove(owner, deleted.id);

    expect(await countOf()).toBe(1);
    expect(await countRows(pool(), 'chat_sessions', 'deleted_at IS NULL')).toBe(2);
  });
});

describe('list (AC14)', () => {
  it('삭제되지 않은 캐릭터만 담고 다른 소유자의 캐릭터는 제외한다', async () => {
    const owner = await newOwner('example-owner-a');
    const other = await newOwner('example-owner-b');
    const kept = await mustCreate(owner, '유지');
    const deleted = await mustCreate(owner, '삭제');
    await mustCreate(other, '남의 것');
    await repository.remove(owner, deleted.id);

    const list = await repository.list(owner);

    expect(list.map((item) => item.id)).toEqual([kept.id]);
    expect(await repository.list(other)).toHaveLength(1);
  });

  it('빈 목록은 빈 배열이다', async () => {
    const owner = await newOwner();

    expect(await repository.list(owner)).toEqual([]);
  });

  it('항목은 id, name, descriptionPreview, lang, versionNo, updatedAt을 담는다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, '예시', { description: '짧은 설명', lang: 'ja' });

    const [item] = await repository.list(owner);

    expect(item).toEqual({
      id: created.id,
      name: '예시',
      descriptionPreview: '짧은 설명',
      lang: 'ja',
      versionNo: 1,
      updatedAt: created.updatedAt,
    });
  });

  it('descriptionPreview는 앞 200자(문자 단위)이고 현재 버전의 설명이다', async () => {
    const owner = await newOwner();
    const long = await mustCreate(owner, '긴 설명', { description: 'ㄱ'.repeat(250) });
    const emoji = await mustCreate(owner, '이모지', { description: '😀'.repeat(250) });
    const exact = await mustCreate(owner, '정확히', { description: 'a'.repeat(200) });
    await mustPublish(owner, exact.id, 1, { description: 'b'.repeat(201) });

    const byId = new Map((await repository.list(owner)).map((item) => [item.id, item]));

    expect(byId.get(long.id)?.descriptionPreview).toBe('ㄱ'.repeat(200));
    expect(Array.from(byId.get(emoji.id)?.descriptionPreview ?? '')).toHaveLength(200);
    expect(byId.get(exact.id)?.descriptionPreview).toBe('b'.repeat(200));
    expect(byId.get(exact.id)?.versionNo).toBe(2);
  });

  it('updated_at 내림차순이고 발행/이름 변경은 목록 맨 위로 올린다', async () => {
    const owner = await newOwner();
    const first = await mustCreate(owner, '첫째');
    const second = await mustCreate(owner, '둘째');
    const third = await mustCreate(owner, '셋째');
    expect((await repository.list(owner)).map((item) => item.id)).toEqual([third.id, second.id, first.id]);

    await mustPublish(owner, first.id, 1);
    expect((await repository.list(owner)).map((item) => item.id)).toEqual([first.id, third.id, second.id]);

    await repository.rename(owner, second.id, '둘째 개명');
    expect((await repository.list(owner)).map((item) => item.id)).toEqual([second.id, first.id, third.id]);
  });

  it('updated_at이 같으면 id 오름차순이다 (안정 정렬)', async () => {
    const owner = await newOwner();
    const created = [await mustCreate(owner, 'a'), await mustCreate(owner, 'b'), await mustCreate(owner, 'c'), await mustCreate(owner, 'd')];
    await pool().query("UPDATE characters SET updated_at = '2026-01-01T00:00:00Z' WHERE owner_id = $1", [owner]);

    const list = await repository.list(owner);

    expect(list.map((item) => item.id)).toEqual(created.map((item) => item.id).sort());
  });
});
