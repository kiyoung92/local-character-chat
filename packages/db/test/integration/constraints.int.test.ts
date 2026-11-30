import { randomUUID } from 'node:crypto';

import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  PG_CODE,
  countRows,
  insertBlob,
  insertCharacter,
  insertMessage,
  insertSession,
  insertSessionFixture,
  insertUser,
  insertVersion,
  pgFailure,
  resetData,
  sha256Like,
  sqlState,
  startMigratedDatabase,
  vectorLiteral,
} from './support.js';
import type { TestDatabase } from './support.js';

// AC3(제약): 벡터 차원, 열거형 CHECK, 부분 유니크, 싱글턴, FK 캐스케이드/제한

let database: TestDatabase;

function pool() {
  return database.client.pool;
}

beforeAll(async () => {
  database = await startMigratedDatabase();
});

afterAll(async () => {
  await database.stop();
});

beforeEach(async () => {
  await resetData(pool());
});

describe('벡터 차원 (vector(1024))', () => {
  it('character_search: 1024차원은 저장되고 1023차원은 거부된다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const insert = (dimensions: number) => () =>
      pool().query('INSERT INTO character_search (character_id, search_text, embedding) VALUES ($1, $2, $3::vector)', [
        characterId,
        'text',
        vectorLiteral(dimensions),
      ]);

    expect(await sqlState(insert(1023))).toBe(PG_CODE.dataException);
    expect(await countRows(pool(), 'character_search')).toBe(0);
    expect(await sqlState(insert(1024))).toBeUndefined();
    expect(await countRows(pool(), 'character_search')).toBe(1);
  });

  it('1025차원도 거부된다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const code = await sqlState(() =>
      pool().query('INSERT INTO character_search (character_id, search_text, embedding) VALUES ($1, $2, $3::vector)', [
        characterId,
        'text',
        vectorLiteral(1025),
      ]),
    );
    expect(code).toBe(PG_CODE.dataException);
  });

  it('오류 메시지가 기대 차원을 알려준다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    await expect(
      pool().query('INSERT INTO character_search (character_id, search_text, embedding) VALUES ($1, $2, $3::vector)', [
        characterId,
        'text',
        vectorLiteral(1023),
      ]),
    ).rejects.toThrow('expected 1024 dimensions, not 1023');
  });

  it('memory_chunks와 lorebook_entries도 1024차원만 받는다', async () => {
    const { characterId, sessionId } = await insertSessionFixture(pool());
    const chunk = (dimensions: number) => () =>
      pool().query(
        'INSERT INTO memory_chunks (id, session_id, start_msg_id, end_msg_id, text, embedding, embed_model) VALUES ($1, $2, $3, $4, $5, $6::vector, $7)',
        [sha256Like('a'), sessionId, randomUUID(), randomUUID(), 'chunk', vectorLiteral(dimensions), 'bge-m3'],
      );
    const lore = (dimensions: number) => () =>
      pool().query('INSERT INTO lorebook_entries (character_id, content, embedding) VALUES ($1, $2, $3::vector)', [
        characterId,
        'entry',
        vectorLiteral(dimensions),
      ]);

    expect(await sqlState(chunk(1023))).toBe(PG_CODE.dataException);
    expect(await sqlState(chunk(1024))).toBeUndefined();
    expect(await sqlState(lore(1023))).toBe(PG_CODE.dataException);
    expect(await sqlState(lore(1024))).toBeUndefined();
  });

  it('임베딩은 NULL을 허용한다 (색인 전 상태)', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const code = await sqlState(() =>
      pool().query('INSERT INTO character_search (character_id, search_text) VALUES ($1, $2)', [characterId, 'text']),
    );
    expect(code).toBeUndefined();
  });
});

describe('대표 아바타 부분 유니크', () => {
  async function insertAsset(characterId: string, blobId: string, kind: string, isPrimary: boolean): Promise<string | undefined> {
    return sqlState(() =>
      pool().query("INSERT INTO character_assets (character_id, kind, blob_id, is_primary, source) VALUES ($1, $2, $3, $4, 'upload')", [
        characterId,
        kind,
        blobId,
        isPrimary,
      ]),
    );
  }

  it('같은 캐릭터의 두 번째 대표 아바타는 거부된다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const blobA = await insertBlob(pool(), sha256Like('a'));
    const blobB = await insertBlob(pool(), sha256Like('b'));

    expect(await insertAsset(characterId, blobA, 'avatar', true)).toBeUndefined();
    expect(await insertAsset(characterId, blobB, 'avatar', true)).toBe(PG_CODE.uniqueViolation);
    expect(await countRows(pool(), 'character_assets')).toBe(1);
  });

  it('대표가 아닌 아바타, 다른 종류의 대표, 다른 캐릭터의 대표 아바타는 허용된다', async () => {
    const userId = await insertUser(pool());
    const first = await insertCharacter(pool(), userId, 'first');
    const second = await insertCharacter(pool(), userId, 'second');
    const blobA = await insertBlob(pool(), sha256Like('a'));
    const blobB = await insertBlob(pool(), sha256Like('b'));

    expect(await insertAsset(first, blobA, 'avatar', true)).toBeUndefined();
    expect(await insertAsset(first, blobA, 'avatar', false)).toBeUndefined();
    expect(await insertAsset(first, blobB, 'avatar', false)).toBeUndefined();
    expect(await insertAsset(first, blobA, 'background', true)).toBeUndefined();
    expect(await insertAsset(first, blobB, 'background', true)).toBeUndefined();
    expect(await insertAsset(second, blobA, 'avatar', true)).toBeUndefined();
  });

  it('기존 대표를 내리면 다른 아바타를 대표로 올릴 수 있다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const blobA = await insertBlob(pool(), sha256Like('a'));
    const blobB = await insertBlob(pool(), sha256Like('b'));
    await insertAsset(characterId, blobA, 'avatar', true);

    await pool().query('UPDATE character_assets SET is_primary = false WHERE blob_id = $1', [blobA]);

    expect(await insertAsset(characterId, blobB, 'avatar', true)).toBeUndefined();
  });

  it('이미지 생성 결과도 생성 작업당 선택(chosen)은 하나뿐이다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const blobA = await insertBlob(pool(), sha256Like('a'));
    const blobB = await insertBlob(pool(), sha256Like('b'));
    const generation = await pool().query<{ id: string }>(
      "INSERT INTO image_generations (character_id, model_profile_id, prompt, seeds, steps, width, height) VALUES ($1, 'flux2-klein-4b', 'p', '{1,2}', 4, 768, 768) RETURNING id",
      [characterId],
    );
    const generationId = generation.rows[0]?.id ?? '';
    const insertOutput = (blobId: string, chosen: boolean) => () =>
      pool().query('INSERT INTO image_generation_outputs (generation_id, blob_id, seed, chosen) VALUES ($1, $2, 1, $3)', [
        generationId,
        blobId,
        chosen,
      ]);

    expect(await sqlState(insertOutput(blobA, true))).toBeUndefined();
    expect(await sqlState(insertOutput(blobB, true))).toBe(PG_CODE.uniqueViolation);
    expect(await sqlState(insertOutput(blobB, false))).toBeUndefined();
  });

  it('페르소나는 사용자당 기본(default)이 하나뿐이다', async () => {
    const userId = await insertUser(pool());
    const insertPersona = (name: string, isDefault: boolean) => () =>
      pool().query('INSERT INTO personas (owner_id, name, is_default) VALUES ($1, $2, $3)', [userId, name, isDefault]);

    expect(await sqlState(insertPersona('a', true))).toBeUndefined();
    expect(await sqlState(insertPersona('b', true))).toBe(PG_CODE.uniqueViolation);
    expect(await sqlState(insertPersona('c', false))).toBeUndefined();
  });

  it('삭제된 페르소나는 기본일 수 없다 (personas_deleted_not_default_check, 23514)', async () => {
    const userId = await insertUser(pool());

    const insertDeletedDefault = await pgFailure(() =>
      pool().query('INSERT INTO personas (owner_id, name, is_default, deleted_at) VALUES ($1, $2, true, now())', [userId, 'a']),
    );
    expect(insertDeletedDefault?.code).toBe(PG_CODE.checkViolation);
    expect(insertDeletedDefault?.constraint).toBe('personas_deleted_not_default_check');

    // 기본 페르소나를 soft delete하려면 is_default를 함께 내려야 한다
    const defaultId = await pool().query<{ id: string }>(
      "INSERT INTO personas (owner_id, name, is_default) VALUES ($1, 'b', true) RETURNING id",
      [userId],
    );
    const id = defaultId.rows[0]?.id;
    const deleteOnly = await pgFailure(() => pool().query('UPDATE personas SET deleted_at = now() WHERE id = $1', [id]));
    expect(deleteOnly?.code).toBe(PG_CODE.checkViolation);
    expect(deleteOnly?.constraint).toBe('personas_deleted_not_default_check');
    expect(await sqlState(() => pool().query('UPDATE personas SET deleted_at = now(), is_default = false WHERE id = $1', [id]))).toBeUndefined();
  });

  it('삭제된 페르소나는 기본 유니크 슬롯을 차지하지 않고, 삭제되지 않은 기본이 따로 있어도 삭제된 비기본 행을 만들 수 있다', async () => {
    const userId = await insertUser(pool());

    expect(await sqlState(() => pool().query("INSERT INTO personas (owner_id, name, is_default) VALUES ($1, 'a', true)", [userId]))).toBeUndefined();
    expect(
      await sqlState(() => pool().query("INSERT INTO personas (owner_id, name, is_default, deleted_at) VALUES ($1, 'b', false, now())", [userId])),
    ).toBeUndefined();
    expect(await countRows(pool(), 'personas', 'deleted_at IS NOT NULL')).toBe(1);
  });
});

describe('열거형 CHECK 제약 (text + CHECK)', () => {
  it('characters.visibility: 정의된 값만 허용한다', async () => {
    const userId = await insertUser(pool());
    const insert = (visibility: string) => () =>
      pool().query('INSERT INTO characters (owner_id, name, visibility) VALUES ($1, $2, $3)', [userId, 'c', visibility]);

    expect(await sqlState(insert('example_invalid'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert('PRIVATE'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert('public'))).toBeUndefined();
    expect(await sqlState(insert('private'))).toBeUndefined();
  });

  it('messages.role / messages.status', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const insert = (role: string, status: string) => () => insertMessage(pool(), sessionId, { role, status });

    expect(await sqlState(insert('tool', 'complete'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert('user', 'pending'))).toBe(PG_CODE.checkViolation);
    for (const status of ['streaming', 'complete', 'cancelled', 'failed', 'blocked']) {
      expect(await sqlState(insert('assistant', status)), status).toBeUndefined();
    }
  });

  it('messages.feedback은 -1 또는 1만 허용하고 NULL도 허용한다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const messageId = await insertMessage(pool(), sessionId);
    const setFeedback = (value: number | null) => () => pool().query('UPDATE messages SET feedback = $1 WHERE id = $2', [value, messageId]);

    expect(await sqlState(setFeedback(0))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(setFeedback(2))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(setFeedback(1))).toBeUndefined();
    expect(await sqlState(setFeedback(-1))).toBeUndefined();
    expect(await sqlState(setFeedback(null))).toBeUndefined();
  });

  it('chat_sessions.rerank_mode', async () => {
    const { userId, characterId, versionId } = await insertSessionFixture(pool());
    const insert = (mode: string) => () =>
      pool().query(
        "INSERT INTO chat_sessions (owner_id, character_id, character_version_id, model_profile_id, rerank_mode) VALUES ($1, $2, $3, 'qwen3-8b', $4)",
        [userId, characterId, versionId, mode],
      );

    expect(await sqlState(insert('always'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert('on'))).toBeUndefined();
  });

  it('llm_calls.purpose', async () => {
    const insert = (purpose: string) => () => pool().query("INSERT INTO llm_calls (profile_id, purpose) VALUES ('qwen3-8b', $1)", [purpose]);

    expect(await sqlState(insert('translate'))).toBe(PG_CODE.checkViolation);
    for (const purpose of ['chat', 'summarize', 'extract', 'embed', 'rerank', 'image_prompt']) {
      expect(await sqlState(insert(purpose)), purpose).toBeUndefined();
    }
  });

  it('lorebook_entries.position / image_generations.status / character_imports.spec', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const blobId = await insertBlob(pool(), sha256Like('c'));

    const lore = (position: string) => () =>
      pool().query('INSERT INTO lorebook_entries (character_id, content, position) VALUES ($1, $2, $3)', [characterId, 'x', position]);
    const generation = (status: string) => () =>
      pool().query(
        "INSERT INTO image_generations (character_id, model_profile_id, prompt, seeds, steps, width, height, status) VALUES ($1, 'm', 'p', '{1}', 1, 1, 1, $2)",
        [characterId, status],
      );
    const imported = (spec: string) => () =>
      pool().query('INSERT INTO character_imports (character_id, original_blob_id, spec) VALUES ($1, $2, $3)', [characterId, blobId, spec]);

    expect(await sqlState(lore('middle'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(lore('after_char'))).toBeUndefined();
    expect(await sqlState(generation('pending'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(generation('succeeded'))).toBeUndefined();
    expect(await sqlState(imported('chara_card_v1'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(imported('chara_card_v3'))).toBeUndefined();
  });

  it('character_assets.kind / character_assets.source / blob_variants.variant', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const blobId = await insertBlob(pool(), sha256Like('d'));
    const variantBlobId = await insertBlob(pool(), sha256Like('e'));

    const asset = (kind: string, source: string) => () =>
      pool().query('INSERT INTO character_assets (character_id, kind, blob_id, source) VALUES ($1, $2, $3, $4)', [
        characterId,
        kind,
        blobId,
        source,
      ]);
    const variant = (name: string) => () =>
      pool().query('INSERT INTO blob_variants (blob_id, variant, variant_blob_id) VALUES ($1, $2, $3)', [blobId, name, variantBlobId]);

    expect(await sqlState(asset('banner', 'upload'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(asset('avatar', 'scrape'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(asset('expression', 'generated'))).toBeUndefined();
    expect(await sqlState(variant('1024'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(variant('512'))).toBeUndefined();
  });

  it('빈 문자열과 대소문자가 다른 값도 거부한다', async () => {
    const userId = await insertUser(pool());
    const insert = (visibility: string) => () =>
      pool().query('INSERT INTO characters (owner_id, name, visibility) VALUES ($1, $2, $3)', [userId, 'c', visibility]);
    expect(await sqlState(insert(''))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert('Public'))).toBe(PG_CODE.checkViolation);
  });
});

describe('gpu_lease 싱글턴', () => {
  const insertLease = (id: number | null) => () =>
    id === null
      ? pool().query("INSERT INTO gpu_lease (mode, holder, expires_at) VALUES ('shared', 'worker', now())")
      : pool().query("INSERT INTO gpu_lease (id, mode, holder, expires_at) VALUES ($1, 'shared', 'worker', now())", [id]);

  it('id=2는 거부된다', async () => {
    expect(await sqlState(insertLease(2))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insertLease(0))).toBe(PG_CODE.checkViolation);
    expect(await countRows(pool(), 'gpu_lease')).toBe(0);
  });

  it('id를 생략하면 기본값 1로 한 행만 들어가고 두 번째는 거부된다', async () => {
    expect(await sqlState(insertLease(null))).toBeUndefined();
    expect(await sqlState(insertLease(1))).toBe(PG_CODE.uniqueViolation);
    expect(await countRows(pool(), 'gpu_lease')).toBe(1);
  });

  it('행의 id를 다른 값으로 바꿀 수 없다', async () => {
    await insertLease(1)();
    expect(await sqlState(() => pool().query('UPDATE gpu_lease SET id = 2'))).toBe(PG_CODE.checkViolation);
  });

  it('mode는 shared 또는 exclusive만 허용한다', async () => {
    const insert = (mode: string) => () =>
      pool().query("INSERT INTO gpu_lease (mode, holder, expires_at) VALUES ($1, 'worker', now())", [mode]);
    expect(await sqlState(insert('private'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert('exclusive'))).toBeUndefined();
  });
});

describe('chat_sessions 캐스케이드', () => {
  async function insertSessionChildren(sessionId: string): Promise<void> {
    const messageId = await insertMessage(pool(), sessionId);
    const otherMessageId = await insertMessage(pool(), sessionId, { parentId: messageId, role: 'assistant' });
    await pool().query(
      "INSERT INTO session_summaries (session_id, level, start_msg_id, end_msg_id, content, token_count) VALUES ($1, 0, $2, $3, 's', 10)",
      [sessionId, messageId, otherMessageId],
    );
    await pool().query(
      "INSERT INTO memory_facts (session_id, subject, predicate, object, importance) VALUES ($1, 'a', 'b', 'c', 5)",
      [sessionId],
    );
    await pool().query("INSERT INTO pinned_notes (session_id, content) VALUES ($1, 'note')", [sessionId]);
    await pool().query(
      "INSERT INTO memory_chunks (id, session_id, start_msg_id, end_msg_id, text, embed_model) VALUES ($1, $2, $3, $4, 't', 'bge-m3')",
      [sha256Like('f'), sessionId, messageId, otherMessageId],
    );
    await pool().query("INSERT INTO llm_calls (session_id, profile_id, purpose) VALUES ($1, 'qwen3-8b', 'chat')", [sessionId]);
  }

  const CHILD_TABLES = ['messages', 'session_summaries', 'memory_facts', 'pinned_notes', 'memory_chunks', 'llm_calls'] as const;

  it('세션을 지우면 메시지, 요약, 사실, 고정 메모, 기억 청크, LLM 호출 기록이 함께 지워진다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    await insertSessionChildren(sessionId);
    for (const table of CHILD_TABLES) {
      expect(await countRows(pool(), table), `${table} before`).toBeGreaterThan(0);
    }

    await pool().query('DELETE FROM chat_sessions WHERE id = $1', [sessionId]);

    for (const table of CHILD_TABLES) {
      expect(await countRows(pool(), table), `${table} after`).toBe(0);
    }
  });

  it('다른 세션의 데이터는 건드리지 않는다', async () => {
    const first = await insertSessionFixture(pool());
    const secondSessionId = await insertSession(pool(), first.userId, first.characterId, first.versionId);
    await insertSessionChildren(first.sessionId);
    await pool().query("INSERT INTO pinned_notes (session_id, content) VALUES ($1, 'keep')", [secondSessionId]);

    await pool().query('DELETE FROM chat_sessions WHERE id = $1', [first.sessionId]);

    expect(await countRows(pool(), 'pinned_notes')).toBe(1);
    expect(await countRows(pool(), 'chat_sessions')).toBe(1);
  });

  it('사용자를 지우면 캐릭터, 버전, 세션, 메시지까지 모두 지워진다', async () => {
    const { userId, sessionId } = await insertSessionFixture(pool());
    await insertMessage(pool(), sessionId);

    await pool().query('DELETE FROM users WHERE id = $1', [userId]);

    for (const table of ['characters', 'character_versions', 'chat_sessions', 'messages']) {
      expect(await countRows(pool(), table), table).toBe(0);
    }
  });

  it('부모 메시지를 지우면 자식 메시지도 함께 지워진다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const parent = await insertMessage(pool(), sessionId);
    await insertMessage(pool(), sessionId, { parentId: parent, role: 'assistant' });

    await pool().query('DELETE FROM messages WHERE id = $1', [parent]);

    expect(await countRows(pool(), 'messages')).toBe(0);
  });

  it('손자까지 연쇄 삭제되고 같은 세션의 다른 가지는 남는다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const root = await insertMessage(pool(), sessionId);
    const child = await insertMessage(pool(), sessionId, { parentId: root, role: 'assistant' });
    await insertMessage(pool(), sessionId, { parentId: child });
    const sibling = await insertMessage(pool(), sessionId, { parentId: root, role: 'assistant' });

    await pool().query('DELETE FROM messages WHERE id = $1', [child]);

    const rest = await pool().query<{ id: string }>('SELECT id FROM messages ORDER BY id');
    expect(rest.rows.map((row) => row.id).sort()).toEqual([root, sibling].sort());
  });

  it('active_leaf_id가 가리키는 메시지를 지우면 NULL이 되고 세션은 남는다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const leaf = await insertMessage(pool(), sessionId);
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $1 WHERE id = $2', [leaf, sessionId]);

    await pool().query('DELETE FROM messages WHERE id = $1', [leaf]);

    const result = await pool().query<{ active_leaf_id: string | null }>('SELECT active_leaf_id FROM chat_sessions WHERE id = $1', [sessionId]);
    expect(result.rows).toEqual([{ active_leaf_id: null }]);
  });

  it('존재하지 않는 세션에 메시지를 넣을 수 없다 (FK)', async () => {
    const code = await sqlState(() => insertMessage(pool(), randomUUID()));
    expect(code).toBe(PG_CODE.foreignKeyViolation);
  });
});

describe('messages 부모 복합 FK (session_id, parent_id)', () => {
  it('parent_id가 NULL인 루트 메시지는 넣을 수 있다 (MATCH SIMPLE)', async () => {
    const { sessionId } = await insertSessionFixture(pool());

    expect(await sqlState(() => insertMessage(pool(), sessionId, { parentId: null }))).toBeUndefined();
    expect(await sqlState(() => insertMessage(pool(), sessionId))).toBeUndefined();
    expect(await countRows(pool(), 'messages', 'parent_id IS NULL')).toBe(2);
  });

  it('같은 세션의 메시지를 부모로 삼을 수 있다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const parent = await insertMessage(pool(), sessionId);

    expect(await sqlState(() => insertMessage(pool(), sessionId, { parentId: parent, role: 'assistant' }))).toBeUndefined();
  });

  it('다른 세션의 메시지를 부모로 삼으면 FK 위반(23503)이고 제약 이름은 messages_session_parent_fk다', async () => {
    const first = await insertSessionFixture(pool());
    const second = await insertSessionFixture(pool());
    const foreignParent = await insertMessage(pool(), first.sessionId);

    const failure = await pgFailure(() => insertMessage(pool(), second.sessionId, { parentId: foreignParent }));

    expect(failure?.code).toBe(PG_CODE.foreignKeyViolation);
    expect(failure?.constraint).toBe('messages_session_parent_fk');
    expect(await countRows(pool(), 'messages', `session_id = '${second.sessionId}'`)).toBe(0);
  });

  it('같은 사용자의 같은 캐릭터 안 다른 세션 사이에서도 교차 부모는 거부된다', async () => {
    const first = await insertSessionFixture(pool());
    const secondSessionId = await insertSession(pool(), first.userId, first.characterId, first.versionId);
    const foreignParent = await insertMessage(pool(), first.sessionId);

    const failure = await pgFailure(() => insertMessage(pool(), secondSessionId, { parentId: foreignParent }));

    expect(failure?.constraint).toBe('messages_session_parent_fk');
  });

  it('존재하지 않는 부모 id도 거부된다 (같은 제약)', async () => {
    const { sessionId } = await insertSessionFixture(pool());

    const failure = await pgFailure(() => insertMessage(pool(), sessionId, { parentId: randomUUID() }));

    expect(failure?.code).toBe(PG_CODE.foreignKeyViolation);
    expect(failure?.constraint).toBe('messages_session_parent_fk');
  });

  it('기존 메시지의 parent_id를 다른 세션 메시지로 바꾸는 UPDATE도 거부된다', async () => {
    const first = await insertSessionFixture(pool());
    const second = await insertSessionFixture(pool());
    const foreignParent = await insertMessage(pool(), first.sessionId);
    const child = await insertMessage(pool(), second.sessionId);

    const failure = await pgFailure(() => pool().query('UPDATE messages SET parent_id = $1 WHERE id = $2', [foreignParent, child]));

    expect(failure?.constraint).toBe('messages_session_parent_fk');
  });
});

describe('순환 참조와 버전', () => {
  it('current_version_id가 가리키는 버전도 단독으로는 지울 수 없다 (23000). 캐릭터와 포인터는 그대로다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const versionId = await insertVersion(pool(), characterId);
    await pool().query('UPDATE characters SET current_version_id = $1 WHERE id = $2', [versionId, characterId]);

    const failure = await pgFailure(() => pool().query('DELETE FROM character_versions WHERE id = $1', [versionId]));

    expect(failure?.code).toBe(PG_CODE.integrityConstraintViolation);
    expect(failure?.message).toContain('deleted only with their character');
    const result = await pool().query<{ current_version_id: string | null }>('SELECT current_version_id FROM characters WHERE id = $1', [characterId]);
    expect(result.rows).toEqual([{ current_version_id: versionId }]);
    expect(await countRows(pool(), 'character_versions')).toBe(1);
  });

  it('포인터가 없는 버전이나 세션이 고정한 버전도 단독 삭제는 거부되고, 세션과 메시지는 지워지지 않는다', async () => {
    const { characterId, versionId, sessionId } = await insertSessionFixture(pool());
    await insertMessage(pool(), sessionId);
    const extraVersion = await insertVersion(pool(), characterId, 2);

    for (const id of [versionId, extraVersion]) {
      const failure = await pgFailure(() => pool().query('DELETE FROM character_versions WHERE id = $1', [id]));
      expect(failure?.code, id).toBe(PG_CODE.integrityConstraintViolation);
    }

    expect(await countRows(pool(), 'character_versions')).toBe(2);
    expect(await countRows(pool(), 'chat_sessions')).toBe(1);
    expect(await countRows(pool(), 'messages')).toBe(1);
  });

  it('여러 버전을 한 문장으로 지워도 캐릭터가 남아 있으면 거부되고 어느 행도 지워지지 않는다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    await insertVersion(pool(), characterId, 1);
    await insertVersion(pool(), characterId, 2);

    const failure = await pgFailure(() => pool().query('DELETE FROM character_versions WHERE character_id = $1', [characterId]));

    expect(failure?.code).toBe(PG_CODE.integrityConstraintViolation);
    expect(await countRows(pool(), 'character_versions')).toBe(2);
  });

  it('버전 UPDATE는 어떤 컬럼이든 거부된다 (23000, 불변)', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const versionId = await insertVersion(pool(), characterId);
    const before = await pool().query('SELECT * FROM character_versions WHERE id = $1', [versionId]);

    const statements = [
      "UPDATE character_versions SET prompt_hash = 'changed' WHERE id = $1",
      "UPDATE character_versions SET lang = 'en' WHERE id = $1",
      'UPDATE character_versions SET version_no = 9 WHERE id = $1',
      // 값을 바꾸지 않는 UPDATE도 막는다
      'UPDATE character_versions SET lang = lang WHERE id = $1',
    ];
    for (const statement of statements) {
      const failure = await pgFailure(() => pool().query(statement, [versionId]));
      expect(failure?.code, statement).toBe(PG_CODE.integrityConstraintViolation);
      expect(failure?.message, statement).toContain('immutable');
    }

    const after = await pool().query('SELECT * FROM character_versions WHERE id = $1', [versionId]);
    expect(after.rows).toEqual(before.rows);
  });

  it('조건에 맞는 행이 없는 UPDATE/DELETE는 트리거가 걸리지 않아 오류 없이 0행이다', async () => {
    const result = await pool().query('UPDATE character_versions SET lang = $1 WHERE id = $2', ['en', randomUUID()]);
    const deleted = await pool().query('DELETE FROM character_versions WHERE id = $1', [randomUUID()]);

    expect(result.rowCount).toBe(0);
    expect(deleted.rowCount).toBe(0);
  });

  it('캐릭터를 지우면 current_version_id가 설정돼 있어도 버전 -> 세션 -> 메시지가 연쇄 삭제되고 사용자는 남는다', async () => {
    const { userId, characterId, versionId, sessionId } = await insertSessionFixture(pool());
    const leaf = await insertMessage(pool(), sessionId);
    await insertMessage(pool(), sessionId, { parentId: leaf, role: 'assistant' });
    await insertVersion(pool(), characterId, 2);
    await pool().query('UPDATE characters SET current_version_id = $1 WHERE id = $2', [versionId, characterId]);
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $1 WHERE id = $2', [leaf, sessionId]);

    await pool().query('DELETE FROM characters WHERE id = $1', [characterId]);

    for (const table of ['characters', 'character_versions', 'chat_sessions', 'messages']) {
      expect(await countRows(pool(), table), table).toBe(0);
    }
    expect(await countRows(pool(), 'users', `id = '${userId}'`)).toBe(1);
  });

  it('사용자를 지우면 current_version_id/active_leaf_id가 설정돼 있어도 캐릭터 -> 버전 -> 세션 -> 메시지가 연쇄 삭제된다', async () => {
    const { userId, characterId, versionId, sessionId } = await insertSessionFixture(pool());
    const leaf = await insertMessage(pool(), sessionId);
    await insertMessage(pool(), sessionId, { parentId: leaf, role: 'assistant' });
    await insertVersion(pool(), characterId, 2);
    await pool().query('UPDATE characters SET current_version_id = $1 WHERE id = $2', [versionId, characterId]);
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $1 WHERE id = $2', [leaf, sessionId]);
    // 다른 사용자의 데이터는 남는다
    const other = await insertSessionFixture(pool());

    await pool().query('DELETE FROM users WHERE id = $1', [userId]);

    expect(await countRows(pool(), 'characters', `id = '${characterId}'`)).toBe(0);
    expect(await countRows(pool(), 'character_versions', `character_id = '${characterId}'`)).toBe(0);
    expect(await countRows(pool(), 'chat_sessions', `id = '${sessionId}'`)).toBe(0);
    expect(await countRows(pool(), 'messages', `session_id = '${sessionId}'`)).toBe(0);
    expect(await countRows(pool(), 'characters', `id = '${other.characterId}'`)).toBe(1);
    expect(await countRows(pool(), 'character_versions', `id = '${other.versionId}'`)).toBe(1);
    expect(await countRows(pool(), 'messages')).toBe(0);
  });

  // 가드 함수는 search_path를 pg_catalog, public으로 고정하고 이름을 public으로 한정하므로 세션의 search_path에 영향받지 않는다
  describe("세션 search_path = '' (DB-3)", () => {
    async function withEmptySearchPath<T>(run: (query: (text: string, values?: unknown[]) => Promise<pg.QueryResult>) => Promise<T>): Promise<T> {
      const connection = await pool().connect();
      try {
        await connection.query("SET search_path = ''");
        const shown = await connection.query<{ search_path: string }>('SHOW search_path');
        // 세션 설정이 실제로 비어 있다 (비어 있지 않으면 이 describe의 전제가 무너진다)
        expect(shown.rows).toEqual([{ search_path: '""' }]);
        return await run((text, values) => connection.query(text, values));
      } finally {
        // 세션 설정이 풀에 남지 않도록 연결을 폐기한다
        connection.release(true);
      }
    }

    it('캐릭터 삭제는 버전(및 세션/메시지)으로 cascade되고 user는 남는다', async () => {
      const { userId, characterId, versionId, sessionId } = await insertSessionFixture(pool());
      await insertMessage(pool(), sessionId);
      await insertVersion(pool(), characterId, 2);
      await pool().query('UPDATE characters SET current_version_id = $1 WHERE id = $2', [versionId, characterId]);

      await withEmptySearchPath(async (query) => {
        await query('DELETE FROM public.characters WHERE id = $1', [characterId]);
      });

      for (const table of ['characters', 'character_versions', 'chat_sessions', 'messages']) {
        expect(await countRows(pool(), table), table).toBe(0);
      }
      expect(await countRows(pool(), 'users', `id = '${userId}'`)).toBe(1);
    });

    it('버전 단독 DELETE는 42P01(relation does not exist)이 아니라 23000으로 거부된다', async () => {
      const { versionId, sessionId } = await insertSessionFixture(pool());
      await insertMessage(pool(), sessionId);

      const failure = await withEmptySearchPath((query) =>
        pgFailure(() => query('DELETE FROM public.character_versions WHERE id = $1', [versionId])),
      );

      expect(failure?.code).toBe(PG_CODE.integrityConstraintViolation);
      expect(failure?.message).toContain('deleted only with their character');
      expect(await countRows(pool(), 'character_versions')).toBe(1);
      expect(await countRows(pool(), 'chat_sessions')).toBe(1);
      expect(await countRows(pool(), 'messages')).toBe(1);
    });

    it('버전 UPDATE는 23000(immutable)으로 거부된다', async () => {
      const { versionId } = await insertSessionFixture(pool());

      const failure = await withEmptySearchPath((query) =>
        pgFailure(() => query("UPDATE public.character_versions SET prompt_hash = 'changed' WHERE id = $1", [versionId])),
      );

      expect(failure?.code).toBe(PG_CODE.integrityConstraintViolation);
      expect(failure?.message).toContain('immutable');
      const row = await pool().query<{ prompt_hash: string }>('SELECT prompt_hash FROM character_versions WHERE id = $1', [versionId]);
      expect(row.rows).toEqual([{ prompt_hash: 'hash' }]);
    });

    it('사용자 삭제 cascade도 search_path와 무관하게 동작한다', async () => {
      const { userId } = await insertSessionFixture(pool());

      await withEmptySearchPath(async (query) => {
        await query('DELETE FROM public.users WHERE id = $1', [userId]);
      });

      for (const table of ['characters', 'character_versions', 'chat_sessions']) {
        expect(await countRows(pool(), table), table).toBe(0);
      }
    });
  });

  it('캐릭터가 여러 개일 때 하나만 지워도 다른 캐릭터의 버전은 보호된다', async () => {
    const userId = await insertUser(pool());
    const first = await insertCharacter(pool(), userId, 'first');
    const second = await insertCharacter(pool(), userId, 'second');
    await insertVersion(pool(), first);
    const keptVersion = await insertVersion(pool(), second);

    await pool().query('DELETE FROM characters WHERE id = $1', [first]);

    expect(await countRows(pool(), 'character_versions')).toBe(1);
    expect((await pgFailure(() => pool().query('DELETE FROM character_versions WHERE id = $1', [keptVersion])))?.code).toBe(
      PG_CODE.integrityConstraintViolation,
    );
  });

  it('(character_id, version_no)는 유일하다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const otherCharacter = await insertCharacter(pool(), userId, 'other');
    await insertVersion(pool(), characterId, 1);

    expect(await sqlState(() => insertVersion(pool(), characterId, 1))).toBe(PG_CODE.uniqueViolation);
    expect(await sqlState(() => insertVersion(pool(), characterId, 2))).toBeUndefined();
    expect(await sqlState(() => insertVersion(pool(), otherCharacter, 1))).toBeUndefined();
  });

  it('version_no는 1 이상이어야 한다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    expect(await sqlState(() => insertVersion(pool(), characterId, 0))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(() => insertVersion(pool(), characterId, -3))).toBe(PG_CODE.checkViolation);
  });

  it('캐릭터를 지우면 버전, 로어북, 검색 행이 함께 지워진다', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    await insertVersion(pool(), characterId);
    await pool().query("INSERT INTO lorebook_entries (character_id, content) VALUES ($1, 'x')", [characterId]);
    await pool().query("INSERT INTO character_search (character_id, search_text) VALUES ($1, 'x')", [characterId]);

    await pool().query('DELETE FROM characters WHERE id = $1', [characterId]);

    for (const table of ['character_versions', 'lorebook_entries', 'character_search']) {
      expect(await countRows(pool(), table), table).toBe(0);
    }
  });
});

describe('blobs 제약과 삭제 정책', () => {
  it('blobs.id는 소문자 64자리 hex만, byte_size는 양수만 허용한다', async () => {
    const insert = (id: string, size: number) => () =>
      pool().query("INSERT INTO blobs (id, mime, byte_size) VALUES ($1, 'image/png', $2)", [id, size]);

    expect(await sqlState(insert('short', 10))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert('A'.repeat(64), 10))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert(sha256Like('a'), 0))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert(sha256Like('a'), 10))).toBeUndefined();
  });

  it('memory_chunks.id도 sha256 hex 형식만 허용한다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const insert = (id: string) => () =>
      pool().query(
        "INSERT INTO memory_chunks (id, session_id, start_msg_id, end_msg_id, text, embed_model) VALUES ($1, $2, $3, $4, 't', 'm')",
        [id, sessionId, randomUUID(), randomUUID()],
      );
    expect(await sqlState(insert('not-a-hash'))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(insert(sha256Like('1')))).toBeUndefined();
  });

  it('변형이 참조 중인 blob은 지울 수 없다 (restrict)', async () => {
    const original = await insertBlob(pool(), sha256Like('a'));
    const thumbnail = await insertBlob(pool(), sha256Like('b'));
    await pool().query("INSERT INTO blob_variants (blob_id, variant, variant_blob_id) VALUES ($1, '256', $2)", [original, thumbnail]);

    expect(await sqlState(() => pool().query('DELETE FROM blobs WHERE id = $1', [thumbnail]))).toBe(PG_CODE.foreignKeyViolation);
  });

  it('원본 blob을 지우면 변형 행이 함께 지워진다 (cascade)', async () => {
    const original = await insertBlob(pool(), sha256Like('a'));
    const thumbnail = await insertBlob(pool(), sha256Like('b'));
    await pool().query("INSERT INTO blob_variants (blob_id, variant, variant_blob_id) VALUES ($1, '256', $2)", [original, thumbnail]);

    await pool().query('DELETE FROM blobs WHERE id = $1', [original]);

    expect(await countRows(pool(), 'blob_variants')).toBe(0);
    expect(await countRows(pool(), 'blobs')).toBe(1);
  });

  it('blob이 자기 자신을 변형으로 가리키면 거부된다 (blob_variants_distinct_check)', async () => {
    const blob = await insertBlob(pool(), sha256Like('a'));

    for (const variant of ['256', 'original']) {
      const failure = await pgFailure(() =>
        pool().query('INSERT INTO blob_variants (blob_id, variant, variant_blob_id) VALUES ($1, $2, $1)', [blob, variant]),
      );
      expect(failure?.code, variant).toBe(PG_CODE.checkViolation);
      expect(failure?.constraint, variant).toBe('blob_variants_distinct_check');
    }
    expect(await countRows(pool(), 'blob_variants')).toBe(0);
  });

  it('기존 변형 행을 자기 참조로 바꾸는 UPDATE도 거부되고, 서로 다른 blob이면 original 변형도 허용된다', async () => {
    const original = await insertBlob(pool(), sha256Like('a'));
    const reencoded = await insertBlob(pool(), sha256Like('b'));
    expect(
      await sqlState(() =>
        pool().query("INSERT INTO blob_variants (blob_id, variant, variant_blob_id) VALUES ($1, 'original', $2)", [original, reencoded]),
      ),
    ).toBeUndefined();

    const failure = await pgFailure(() =>
      pool().query("UPDATE blob_variants SET variant_blob_id = blob_id WHERE blob_id = $1 AND variant = 'original'", [original]),
    );

    expect(failure?.constraint).toBe('blob_variants_distinct_check');
  });

  it('캐릭터 에셋이 참조 중인 blob은 지울 수 없다 (restrict)', async () => {
    const userId = await insertUser(pool());
    const characterId = await insertCharacter(pool(), userId);
    const blob = await insertBlob(pool(), sha256Like('a'));
    await pool().query("INSERT INTO character_assets (character_id, kind, blob_id, source) VALUES ($1, 'avatar', $2, 'upload')", [characterId, blob]);

    expect(await sqlState(() => pool().query('DELETE FROM blobs WHERE id = $1', [blob]))).toBe(PG_CODE.foreignKeyViolation);
  });
});

describe('그 밖의 제약', () => {
  it('messages.id에는 DB 기본값이 없다 (애플리케이션이 UUIDv7 발급)', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const code = await sqlState(() =>
      pool().query("INSERT INTO messages (session_id, role, status) VALUES ($1, 'user', 'complete')", [sessionId]),
    );
    expect(code).toBe(PG_CODE.notNullViolation);
  });

  it('messages.status에는 기본값이 없다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const code = await sqlState(() =>
      pool().query("INSERT INTO messages (id, session_id, role) VALUES ($1, $2, 'user')", [randomUUID(), sessionId]),
    );
    expect(code).toBe(PG_CODE.notNullViolation);
  });

  it('outbox.id는 GENERATED ALWAYS라서 직접 지정할 수 없고, created_at 기본값이 채워진다', async () => {
    const explicit = await sqlState(() =>
      pool().query("INSERT INTO outbox (id, topic, key, envelope) VALUES (99, 't', 'k', '{}'::jsonb)"),
    );
    expect(explicit).toBe(PG_CODE.generatedAlways);

    await pool().query("INSERT INTO outbox (topic, key, envelope) VALUES ('t', 'k', '{}'::jsonb)");
    const result = await pool().query<{ id: string; created_at: Date; published_at: Date | null }>('SELECT id::text, created_at, published_at FROM outbox');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.id).toBe('1');
    expect(result.rows[0]?.created_at).toBeInstanceOf(Date);
    expect(result.rows[0]?.published_at).toBeNull();
  });

  it('memory_facts.importance는 1~10, session_summaries.level은 0 이상이다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const fact = (importance: number) => () =>
      pool().query("INSERT INTO memory_facts (session_id, subject, predicate, object, importance) VALUES ($1, 'a', 'b', 'c', $2)", [
        sessionId,
        importance,
      ]);
    const summary = (level: number) => () =>
      pool().query("INSERT INTO session_summaries (session_id, level, start_msg_id, end_msg_id, content, token_count) VALUES ($1, $2, $3, $4, 's', 1)", [
        sessionId,
        level,
        randomUUID(),
        randomUUID(),
      ]);

    expect(await sqlState(fact(0))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(fact(11))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(fact(1))).toBeUndefined();
    expect(await sqlState(fact(10))).toBeUndefined();
    expect(await sqlState(summary(-1))).toBe(PG_CODE.checkViolation);
    expect(await sqlState(summary(0))).toBeUndefined();
  });

  it('session_summaries의 (session_id, level, start_msg_id, end_msg_id)는 유일하다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const start = randomUUID();
    const end = randomUUID();
    const insert = (level: number) => () =>
      pool().query("INSERT INTO session_summaries (session_id, level, start_msg_id, end_msg_id, content, token_count) VALUES ($1, $2, $3, $4, 's', 1)", [
        sessionId,
        level,
        start,
        end,
      ]);

    expect(await sqlState(insert(0))).toBeUndefined();
    expect(await sqlState(insert(0))).toBe(PG_CODE.uniqueViolation);
    expect(await sqlState(insert(1))).toBeUndefined();
  });

  it('processed_events는 (consumer, event_id)가 기본 키다', async () => {
    const eventId = randomUUID();
    const insert = (consumer: string) => () => pool().query('INSERT INTO processed_events (consumer, event_id) VALUES ($1, $2)', [consumer, eventId]);

    expect(await sqlState(insert('memory-chunker'))).toBeUndefined();
    expect(await sqlState(insert('memory-chunker'))).toBe(PG_CODE.uniqueViolation);
    expect(await sqlState(insert('memory-summarizer'))).toBeUndefined();
  });

  it('태그 이름은 소유자 안에서 유일하다', async () => {
    const owner = await insertUser(pool(), 'a');
    const other = await insertUser(pool(), 'b');
    const insert = (ownerId: string) => () => pool().query("INSERT INTO tags (owner_id, name) VALUES ($1, 'fantasy')", [ownerId]);

    expect(await sqlState(insert(owner))).toBeUndefined();
    expect(await sqlState(insert(owner))).toBe(PG_CODE.uniqueViolation);
    expect(await sqlState(insert(other))).toBeUndefined();
  });

  it('chat_sessions에는 존재하는 캐릭터와 버전이 필요하다 (FK)', async () => {
    const userId = await insertUser(pool());
    expect(await sqlState(() => insertSession(pool(), userId, randomUUID(), randomUUID()))).toBe(PG_CODE.foreignKeyViolation);
  });

  it('app_settings는 key가 기본 키이고 value는 NOT NULL이다', async () => {
    expect(await sqlState(() => pool().query("INSERT INTO app_settings (key, value) VALUES ('reranker', '{}'::jsonb)"))).toBeUndefined();
    expect(await sqlState(() => pool().query("INSERT INTO app_settings (key, value) VALUES ('reranker', '{}'::jsonb)"))).toBe(PG_CODE.uniqueViolation);
    expect(await sqlState(() => pool().query("INSERT INTO app_settings (key) VALUES ('other')"))).toBe(PG_CODE.notNullViolation);
  });
});

describe('0004 chat streaming 제약 (AC19)', () => {
  const HASH = sha256Like('a');

  function insertKey(
    userId: string,
    sessionId: string,
    overrides: { readonly key?: string; readonly hash?: string } = {},
  ): () => Promise<unknown> {
    return () =>
      pool().query(
        'INSERT INTO idempotency_keys (owner_id, key, session_id, request_hash, user_message_id, assistant_message_id) VALUES ($1, $2, $3, $4, $5, $6)',
        [userId, overrides.key ?? 'example-key-0001', sessionId, overrides.hash ?? HASH, randomUUID(), randomUUID()],
      );
  }

  it('messages.error_code는 5개 코드만 허용한다 (CHECK 23514)', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const failed = await insertMessage(pool(), sessionId, { status: 'failed' });

    for (const code of ['ollama_unavailable', 'model_not_installed', 'timeout', 'interrupted', 'internal']) {
      expect(await sqlState(() => pool().query('UPDATE messages SET error_code = $1 WHERE id = $2', [code, failed])), code).toBeUndefined();
    }
    const failure = await pgFailure(() => pool().query("UPDATE messages SET error_code = 'cancelled' WHERE id = $1", [failed]));
    expect(failure).toMatchObject({ code: PG_CODE.checkViolation, constraint: 'messages_error_code_check' });
  });

  it('error_code는 status가 failed일 때만 가질 수 있다 (messages_error_code_status_check)', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    for (const status of ['complete', 'streaming', 'cancelled', 'blocked']) {
      const id = await insertMessage(pool(), sessionId, { status });
      const failure = await pgFailure(() => pool().query("UPDATE messages SET error_code = 'internal' WHERE id = $1", [id]));
      expect(failure, status).toMatchObject({ code: PG_CODE.checkViolation, constraint: 'messages_error_code_status_check' });
    }
    // error_code가 NULL이면 어떤 상태든 허용, failed에서 코드가 없는 행도 허용
    const failedWithoutCode = await insertMessage(pool(), sessionId, { status: 'failed' });
    expect(await countRows(pool(), 'messages', `id = '${failedWithoutCode}' AND error_code IS NULL`)).toBe(1);
  });

  it('messages.finish_reason은 stop/length만 허용한다 (CHECK 23514, messages_finish_reason_check)', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const done = await insertMessage(pool(), sessionId, { status: 'complete' });

    for (const reason of ['stop', 'length']) {
      expect(await sqlState(() => pool().query('UPDATE messages SET finish_reason = $1 WHERE id = $2', [reason, done])), reason).toBeUndefined();
    }
    for (const bad of ['cancelled', 'STOP', '', 'tool_calls']) {
      const failure = await pgFailure(() => pool().query('UPDATE messages SET finish_reason = $1 WHERE id = $2', [bad, done]));
      expect(failure, bad).toMatchObject({ code: PG_CODE.checkViolation, constraint: 'messages_finish_reason_check' });
    }
  });

  it('finish_reason은 status가 complete일 때만 가질 수 있다 (messages_finish_reason_status_check)', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    for (const status of ['streaming', 'failed', 'cancelled', 'blocked']) {
      const id = await insertMessage(pool(), sessionId, { status });
      const failure = await pgFailure(() => pool().query("UPDATE messages SET finish_reason = 'stop' WHERE id = $1", [id]));
      expect(failure, status).toMatchObject({ code: PG_CODE.checkViolation, constraint: 'messages_finish_reason_status_check' });
    }
    // NULL이면 어떤 상태든 허용, complete + finish_reason NULL(사용자 메시지, 첫 인사)도 허용
    const user = await insertMessage(pool(), sessionId, { status: 'complete', role: 'user' });
    expect(await countRows(pool(), 'messages', `id = '${user}' AND finish_reason IS NULL`)).toBe(1);
  });

  it('streaming → complete 전이와 finish_reason을 한 문장으로 쓰면 통과한다 (러너의 완료 UPDATE 형태)', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const streaming = await insertMessage(pool(), sessionId, { status: 'streaming', role: 'assistant' });

    await pool().query("UPDATE messages SET status = 'complete', content = '응답', finish_reason = 'length' WHERE id = $1", [streaming]);

    expect(await countRows(pool(), 'messages', `id = '${streaming}' AND status = 'complete' AND finish_reason = 'length'`)).toBe(1);
  });

  it('상태를 streaming → failed로 바꾸며 error_code를 함께 넣는 UPDATE는 통과한다', async () => {
    const { sessionId } = await insertSessionFixture(pool());
    const streaming = await insertMessage(pool(), sessionId, { status: 'streaming', role: 'assistant' });

    await pool().query("UPDATE messages SET status = 'failed', error_code = 'interrupted' WHERE id = $1", [streaming]);

    expect(await countRows(pool(), 'messages', `id = '${streaming}' AND status = 'failed' AND error_code = 'interrupted'`)).toBe(1);
  });

  it('idempotency_keys: 정상 행은 삽입되고 (owner_id, key) 중복은 23505다', async () => {
    const { userId, sessionId } = await insertSessionFixture(pool());

    expect(await sqlState(insertKey(userId, sessionId))).toBeUndefined();
    const duplicate = await pgFailure(insertKey(userId, sessionId));

    expect(duplicate).toMatchObject({ code: PG_CODE.uniqueViolation, constraint: 'idempotency_keys_pk' });
    expect(await countRows(pool(), 'idempotency_keys')).toBe(1);
  });

  it('같은 키라도 소유자가 다르면 따로 저장된다', async () => {
    const first = await insertSessionFixture(pool());
    const second = await insertSessionFixture(pool());

    expect(await sqlState(insertKey(first.userId, first.sessionId))).toBeUndefined();
    expect(await sqlState(insertKey(second.userId, second.sessionId))).toBeUndefined();
    expect(await countRows(pool(), 'idempotency_keys')).toBe(2);
  });

  it('키 길이는 8~128자다 (7자와 129자는 거부, 8자와 128자는 허용)', async () => {
    const { userId, sessionId } = await insertSessionFixture(pool());

    const short = await pgFailure(insertKey(userId, sessionId, { key: 'a'.repeat(7) }));
    const long = await pgFailure(insertKey(userId, sessionId, { key: 'a'.repeat(129) }));

    expect(short).toMatchObject({ code: PG_CODE.checkViolation, constraint: 'idempotency_keys_key_check' });
    expect(long).toMatchObject({ code: PG_CODE.checkViolation, constraint: 'idempotency_keys_key_check' });
    expect(await sqlState(insertKey(userId, sessionId, { key: 'b'.repeat(8) }))).toBeUndefined();
    expect(await sqlState(insertKey(userId, sessionId, { key: 'c'.repeat(128) }))).toBeUndefined();
  });

  it('request_hash는 소문자 64자 hex만 허용한다', async () => {
    const { userId, sessionId } = await insertSessionFixture(pool());

    for (const hash of ['A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), `${'a'.repeat(63)}g`, '']) {
      const failure = await pgFailure(insertKey(userId, sessionId, { hash }));
      expect(failure, hash).toMatchObject({ code: PG_CODE.checkViolation, constraint: 'idempotency_keys_request_hash_check' });
    }
    expect(await countRows(pool(), 'idempotency_keys')).toBe(0);
  });

  it('존재하지 않는 소유자·세션은 FK 위반(23503)이다', async () => {
    const { userId, sessionId } = await insertSessionFixture(pool());

    expect(await sqlState(insertKey(randomUUID(), sessionId))).toBe(PG_CODE.foreignKeyViolation);
    expect(await sqlState(insertKey(userId, randomUUID()))).toBe(PG_CODE.foreignKeyViolation);
  });

  it('메시지 ID는 FK가 아니므로 메시지가 없어도 저장되고, 메시지를 지워도 키는 남는다 (설계: 키 행을 먼저 삽입)', async () => {
    const { userId, sessionId } = await insertSessionFixture(pool());
    const message = await insertMessage(pool(), sessionId);
    await pool().query(
      'INSERT INTO idempotency_keys (owner_id, key, session_id, request_hash, user_message_id, assistant_message_id) VALUES ($1, $2, $3, $4, $5, $5)',
      [userId, 'example-key-0002', sessionId, HASH, message],
    );

    await pool().query('DELETE FROM messages WHERE id = $1', [message]);

    expect(await countRows(pool(), 'idempotency_keys')).toBe(1);
  });

  it('세션을 물리 삭제하면 그 세션의 키만 cascade로 지워진다', async () => {
    const first = await insertSessionFixture(pool());
    const second = await insertSessionFixture(pool());
    await insertKey(first.userId, first.sessionId, { key: 'example-key-1001' })();
    await insertKey(second.userId, second.sessionId, { key: 'example-key-2001' })();

    await pool().query('DELETE FROM chat_sessions WHERE id = $1', [first.sessionId]);

    expect(await countRows(pool(), 'idempotency_keys', `session_id = '${first.sessionId}'`)).toBe(0);
    expect(await countRows(pool(), 'idempotency_keys', `session_id = '${second.sessionId}'`)).toBe(1);
  });

  it('사용자를 물리 삭제하면 그 사용자의 키가 모두 cascade로 지워진다', async () => {
    const first = await insertSessionFixture(pool());
    const second = await insertSessionFixture(pool());
    await insertKey(first.userId, first.sessionId, { key: 'example-key-1001' })();
    await insertKey(first.userId, first.sessionId, { key: 'example-key-1002' })();
    await insertKey(second.userId, second.sessionId, { key: 'example-key-2001' })();

    await pool().query('DELETE FROM users WHERE id = $1', [first.userId]);

    expect(await countRows(pool(), 'idempotency_keys', `owner_id = '${first.userId}'`)).toBe(0);
    expect(await countRows(pool(), 'idempotency_keys', `owner_id = '${second.userId}'`)).toBe(1);
  });

  it('캐릭터를 물리 삭제해 세션이 cascade되면 키도 함께 지워진다', async () => {
    const { userId, characterId, sessionId } = await insertSessionFixture(pool());
    await insertKey(userId, sessionId)();

    await pool().query('DELETE FROM characters WHERE id = $1', [characterId]);

    expect(await countRows(pool(), 'idempotency_keys')).toBe(0);
  });
});
