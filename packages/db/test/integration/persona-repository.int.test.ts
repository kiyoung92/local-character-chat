import { randomUUID } from 'node:crypto';

import { ModelProfileIdSchema, PersonaIdSchema, UserIdSchema } from '@lcc/shared';
import type { CharacterContent, CharacterId, PersonaId, UserId } from '@lcc/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createCharacterRepository, createPersonaRepository, createSessionRepository } from '../../src/index.js';
import type { PersonaRecord, PersonaRepository } from '../../src/index.js';
import {
  countRows,
  insertCharacter,
  insertSession,
  insertUser,
  insertVersion,
  resetData,
  startMigratedDatabase,
} from './support.js';
import type { TestDatabase } from './support.js';

// 페르소나 저장소(Drizzle) 통합 테스트: CRUD, 소유자 스코프, 대화 수, soft delete, 기본 페르소나 직렬화(동시성)

let database: TestDatabase;
let repository: PersonaRepository;

function pool() {
  return database.client.pool;
}

beforeAll(async () => {
  database = await startMigratedDatabase();
  repository = createPersonaRepository(database.client.db);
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

// 실패하면 테스트를 즉시 실패시키고 값을 돌려준다
async function mustCreate(owner: UserId, name: string, options: { description?: string; isDefault?: boolean } = {}): Promise<PersonaRecord> {
  const result = await repository.create(owner, { name, description: options.description ?? '', isDefault: options.isDefault ?? false });
  if (!result.ok) {
    throw new Error(`create failed: ${result.error.kind}`);
  }
  return result.value;
}

async function defaultsOf(owner: UserId): Promise<readonly string[]> {
  const result = await pool().query<{ id: string }>(
    'SELECT id FROM personas WHERE owner_id = $1 AND is_default AND deleted_at IS NULL ORDER BY id',
    [owner],
  );
  return result.rows.map((row) => row.id);
}

// 캐릭터, 버전, 세션을 만들고 페르소나를 연결한다
async function insertLinkedSession(
  owner: UserId,
  persona: PersonaId,
  options: { readonly characterDeleted?: boolean; readonly sessionDeleted?: boolean } = {},
): Promise<{ readonly characterId: string; readonly sessionId: string }> {
  const characterId = await insertCharacter(pool(), owner);
  const versionId = await insertVersion(pool(), characterId);
  const sessionId = await insertSession(pool(), owner, characterId, versionId);
  await pool().query('UPDATE chat_sessions SET persona_id = $1 WHERE id = $2', [persona, sessionId]);
  if (options.sessionDeleted === true) {
    await pool().query('UPDATE chat_sessions SET deleted_at = now() WHERE id = $1', [sessionId]);
  }
  if (options.characterDeleted === true) {
    await pool().query('UPDATE characters SET deleted_at = now() WHERE id = $1', [characterId]);
  }
  return { characterId, sessionId };
}

async function sessionPersonaId(sessionId: string): Promise<string | null> {
  const result = await pool().query<{ persona_id: string | null }>('SELECT persona_id FROM chat_sessions WHERE id = $1', [sessionId]);
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('session row missing');
  }
  return row.persona_id;
}

describe('create', () => {
  it('첫 페르소나는 자동으로 기본이 되지 않고 sessionCount는 0이다', async () => {
    const owner = await newOwner();

    const created = await mustCreate(owner, '예시 페르소나', { description: '예시 설명' });

    expect(created).toMatchObject({ name: '예시 페르소나', description: '예시 설명', isDefault: false, sessionCount: 0 });
    expect(created.createdAt).toBeInstanceOf(Date);
    expect(created.updatedAt).toBeInstanceOf(Date);
    expect(await defaultsOf(owner)).toEqual([]);
  });

  it('isDefault true로 만들면 기본이 된다', async () => {
    const owner = await newOwner();

    const created = await mustCreate(owner, 'a', { isDefault: true });

    expect(created.isDefault).toBe(true);
    expect(await defaultsOf(owner)).toEqual([created.id]);
  });

  it('새 기본 페르소나를 만들면 이전 기본은 해제된다 (기본은 항상 하나)', async () => {
    const owner = await newOwner();
    const first = await mustCreate(owner, 'a', { isDefault: true });

    const second = await mustCreate(owner, 'b', { isDefault: true });

    expect(await defaultsOf(owner)).toEqual([second.id]);
    const list = await repository.list(owner);
    expect(list.find((item) => item.id === first.id)?.isDefault).toBe(false);
  });

  it('이름이 같은 페르소나도 만들 수 있다 (중복 허용)', async () => {
    const owner = await newOwner();

    await mustCreate(owner, '같은 이름');
    await mustCreate(owner, '같은 이름');

    expect(await repository.list(owner)).toHaveLength(2);
  });

  it('다른 사용자의 기본 페르소나는 건드리지 않는다', async () => {
    const owner = await newOwner('example-owner-a');
    const other = await newOwner('example-owner-b');
    const otherDefault = await mustCreate(other, 'other', { isDefault: true });

    await mustCreate(owner, 'mine', { isDefault: true });

    expect(await defaultsOf(other)).toEqual([otherDefault.id]);
  });

  it('존재하지 않는 소유자는 FK 위반(23503)을 그대로 던진다 (409/404로 바꾸지 않는다)', async () => {
    await expect(repository.create(UserIdSchema.parse(randomUUID()), { name: 'a', description: '', isDefault: false })).rejects.toThrow();
  });
});

describe('list', () => {
  it('비어 있으면 빈 배열이다', async () => {
    expect(await repository.list(await newOwner())).toEqual([]);
  });

  it('created_at 오름차순으로, 같은 시각이면 id 오름차순으로 정렬한다', async () => {
    const owner = await newOwner();
    const sameTime = '2026-01-01T00:00:00.000Z';
    const ids = ['00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-00000000000a'];
    for (const id of ids) {
      await pool().query("INSERT INTO personas (id, owner_id, name, created_at) VALUES ($1, $2, 'same', $3)", [id, owner, sameTime]);
    }
    await pool().query("INSERT INTO personas (owner_id, name, created_at) VALUES ($1, 'earlier', '2025-12-31T00:00:00.000Z')", [owner]);
    await pool().query("INSERT INTO personas (owner_id, name, created_at) VALUES ($1, 'later', '2026-01-02T00:00:00.000Z')", [owner]);

    const list = await repository.list(owner);

    expect(list.map((item) => item.name)).toEqual(['earlier', 'same', 'same', 'later']);
    expect(list.slice(1, 3).map((item) => item.id)).toEqual(['00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b']);
  });

  it('다른 사용자의 페르소나는 보이지 않는다', async () => {
    const owner = await newOwner('example-owner-a');
    const other = await newOwner('example-owner-b');
    await mustCreate(owner, 'mine');
    await mustCreate(other, 'theirs');

    expect((await repository.list(owner)).map((item) => item.name)).toEqual(['mine']);
    expect((await repository.list(other)).map((item) => item.name)).toEqual(['theirs']);
  });

  it('삭제된 페르소나는 제외한다', async () => {
    const owner = await newOwner();
    const keep = await mustCreate(owner, 'keep');
    const drop = await mustCreate(owner, 'drop');
    await repository.remove(owner, drop.id);

    expect((await repository.list(owner)).map((item) => item.id)).toEqual([keep.id]);
  });
});

describe('sessionCount', () => {
  it('삭제되지 않은 캐릭터의 삭제되지 않은 대화만 센다', async () => {
    const owner = await newOwner();
    const persona = await mustCreate(owner, 'a');
    const other = await mustCreate(owner, 'b');
    await insertLinkedSession(owner, persona.id);
    await insertLinkedSession(owner, persona.id);
    await insertLinkedSession(owner, persona.id, { sessionDeleted: true });
    await insertLinkedSession(owner, persona.id, { characterDeleted: true });
    await insertLinkedSession(owner, other.id);

    const list = await repository.list(owner);

    expect(list.find((item) => item.id === persona.id)?.sessionCount).toBe(2);
    expect(list.find((item) => item.id === other.id)?.sessionCount).toBe(1);
  });

  it('같은 캐릭터의 여러 대화도 각각 센다', async () => {
    const owner = await newOwner();
    const persona = await mustCreate(owner, 'a');
    const characterId = await insertCharacter(pool(), owner);
    const versionId = await insertVersion(pool(), characterId);
    for (let index = 0; index < 3; index += 1) {
      const sessionId = await insertSession(pool(), owner, characterId, versionId);
      await pool().query('UPDATE chat_sessions SET persona_id = $1 WHERE id = $2', [persona.id, sessionId]);
    }

    expect((await repository.list(owner))[0]?.sessionCount).toBe(3);
  });

  it('update 결과에도 현재 대화 수가 들어 있다', async () => {
    const owner = await newOwner();
    const persona = await mustCreate(owner, 'a');
    await insertLinkedSession(owner, persona.id);

    const updated = await repository.update(owner, persona.id, { name: 'b' });

    expect(updated.ok && updated.value.sessionCount).toBe(1);
  });
});

describe('sessionCount: 대화 저장소로 만든 대화 (M1 I4, AC13)', () => {
  it('대화 생성/삭제와 캐릭터 삭제가 대화 수에 반영되고, 페르소나를 삭제하면 대화는 페르소나 없이 남는다', async () => {
    const owner = await newOwner();
    const persona = await mustCreate(owner, 'a');
    const characters = createCharacterRepository(database.client.db);
    const sessions = createSessionRepository(database.client.db);
    const content: CharacterContent = {
      description: '',
      personality: '',
      scenario: '',
      greeting: '예시 첫 인사',
      alternateGreetings: [],
      exampleDialogs: [],
      systemPrompt: '',
      postHistoryInstructions: '',
      lang: 'ko',
    };
    const first = await characters.create(owner, { name: '첫째', content });
    const second = await characters.create(owner, { name: '둘째', content });
    const data = (characterId: CharacterId) => ({
      characterId,
      characterVersionNo: 1,
      personaId: persona.id,
      modelProfileId: ModelProfileIdSchema.parse('qwen3-8b'),
      greetingIndex: 0,
    });
    const countOf = async (): Promise<number | undefined> => (await repository.list(owner)).find((item) => item.id === persona.id)?.sessionCount;

    const a = await sessions.create(owner, data(first.id));
    await sessions.create(owner, data(first.id));
    await sessions.create(owner, data(second.id));
    expect(await countOf()).toBe(3);

    if (a.ok) {
      await sessions.remove(owner, a.value.id);
    }
    expect(await countOf()).toBe(2);

    await characters.remove(owner, second.id);
    expect(await countOf()).toBe(1);

    await repository.remove(owner, persona.id);
    const remaining = await sessions.list(owner, { limit: 10 });
    expect(remaining.map((item) => item.persona)).toEqual([null]);
  });
});

describe('update', () => {
  it('이름과 설명을 바꾸고 updated_at을 갱신하며 created_at은 유지한다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, 'a', { description: 'old' });

    const result = await repository.update(owner, created.id, { name: 'b', description: 'new' });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value).toMatchObject({ id: created.id, name: 'b', description: 'new', isDefault: false });
    expect(result.value.createdAt.getTime()).toBe(created.createdAt.getTime());
    expect(result.value.updatedAt.getTime()).toBeGreaterThan(created.updatedAt.getTime());
  });

  it('undefined인 필드는 바꾸지 않는다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, 'a', { description: 'keep', isDefault: true });

    const result = await repository.update(owner, created.id, { name: 'b', description: undefined, isDefault: undefined });

    expect(result.ok && result.value).toMatchObject({ name: 'b', description: 'keep', isDefault: true });
  });

  it('설명을 빈 문자열로 바꿀 수 있다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, 'a', { description: 'text' });

    const result = await repository.update(owner, created.id, { description: '' });

    expect(result.ok && result.value.description).toBe('');
  });

  it('기본으로 설정하면 이전 기본은 해제되고 기본은 정확히 하나다', async () => {
    const owner = await newOwner();
    const first = await mustCreate(owner, 'a', { isDefault: true });
    const second = await mustCreate(owner, 'b');

    const result = await repository.update(owner, second.id, { isDefault: true });

    expect(result.ok && result.value.isDefault).toBe(true);
    expect(await defaultsOf(owner)).toEqual([second.id]);
    expect((await repository.list(owner)).find((item) => item.id === first.id)?.isDefault).toBe(false);
  });

  it('이미 기본인 페르소나를 다시 기본으로 설정해도 성공하고 하나만 유지된다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, 'a', { isDefault: true });

    const result = await repository.update(owner, created.id, { isDefault: true });

    expect(result.ok).toBe(true);
    expect(await defaultsOf(owner)).toEqual([created.id]);
  });

  it('기본을 해제하면 기본이 없는 상태가 된다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, 'a', { isDefault: true });

    const result = await repository.update(owner, created.id, { isDefault: false });

    expect(result.ok && result.value.isDefault).toBe(false);
    expect(await defaultsOf(owner)).toEqual([]);
  });

  it('토글을 반복해도 기본은 항상 많아야 하나다', async () => {
    const owner = await newOwner();
    const a = await mustCreate(owner, 'a');
    const b = await mustCreate(owner, 'b');
    const steps: readonly (readonly [PersonaId, boolean, readonly string[]])[] = [
      [a.id, true, [a.id]],
      [b.id, true, [b.id]],
      [b.id, false, []],
      [a.id, true, [a.id]],
      [a.id, false, []],
    ];

    for (const [id, isDefault, expected] of steps) {
      await repository.update(owner, id, { isDefault });
      expect(await defaultsOf(owner)).toEqual(expected);
    }
  });

  it('없는 id는 not_found이고 기본 설정 요청이어도 기존 기본을 해제하지 않는다 (쓰기 전에 실패)', async () => {
    const owner = await newOwner();
    const existing = await mustCreate(owner, 'a', { isDefault: true });

    const result = await repository.update(owner, PersonaIdSchema.parse(randomUUID()), { isDefault: true });

    expect(result).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await defaultsOf(owner)).toEqual([existing.id]);
  });

  it('다른 사용자의 페르소나는 not_found이고 변경되지 않는다', async () => {
    const owner = await newOwner('example-owner-a');
    const other = await newOwner('example-owner-b');
    const theirs = await mustCreate(other, 'theirs');

    const result = await repository.update(owner, theirs.id, { name: 'hijack', isDefault: true });

    expect(result).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect((await repository.list(other))[0]).toMatchObject({ name: 'theirs', isDefault: false });
  });

  it('삭제된 페르소나는 not_found이고 되살아나지 않는다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, 'a');
    await repository.remove(owner, created.id);

    const result = await repository.update(owner, created.id, { name: 'b', isDefault: true });

    expect(result).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await repository.list(owner)).toEqual([]);
    expect(await countRows(pool(), 'personas', 'deleted_at IS NOT NULL AND is_default')).toBe(0);
  });
});

describe('remove (soft delete)', () => {
  it('deleted_at을 채우고 is_default를 내리며 행은 남긴다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, 'a', { isDefault: true });

    const result = await repository.remove(owner, created.id);

    expect(result.ok).toBe(true);
    const row = await pool().query<{ deleted_at: Date | null; is_default: boolean; updated_at: Date }>(
      'SELECT deleted_at, is_default, updated_at FROM personas WHERE id = $1',
      [created.id],
    );
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0]?.deleted_at).toBeInstanceOf(Date);
    expect(row.rows[0]?.is_default).toBe(false);
    expect(row.rows[0]?.updated_at.getTime()).toBeGreaterThanOrEqual(created.updatedAt.getTime());
  });

  it('기본 페르소나를 삭제하면 기본이 없는 상태가 된다 (자동 승계 없음)', async () => {
    const owner = await newOwner();
    const defaultPersona = await mustCreate(owner, 'a', { isDefault: true });
    await mustCreate(owner, 'b');

    await repository.remove(owner, defaultPersona.id);

    expect(await defaultsOf(owner)).toEqual([]);
  });

  it('이 페르소나를 쓰던 대화의 persona_id를 NULL로 만든다 (삭제된 대화 포함, 다른 페르소나의 대화는 유지)', async () => {
    const owner = await newOwner();
    const target = await mustCreate(owner, 'target');
    const other = await mustCreate(owner, 'other');
    const live = await insertLinkedSession(owner, target.id);
    const deletedSession = await insertLinkedSession(owner, target.id, { sessionDeleted: true });
    const deletedCharacter = await insertLinkedSession(owner, target.id, { characterDeleted: true });
    const unrelated = await insertLinkedSession(owner, other.id);

    await repository.remove(owner, target.id);

    expect(await sessionPersonaId(live.sessionId)).toBeNull();
    expect(await sessionPersonaId(deletedSession.sessionId)).toBeNull();
    expect(await sessionPersonaId(deletedCharacter.sessionId)).toBeNull();
    expect(await sessionPersonaId(unrelated.sessionId)).toBe(other.id);
    expect(await countRows(pool(), 'chat_sessions')).toBe(4);
  });

  it('없는 id는 not_found이고 대화는 건드리지 않는다', async () => {
    const owner = await newOwner();
    const persona = await mustCreate(owner, 'a');
    const session = await insertLinkedSession(owner, persona.id);

    const result = await repository.remove(owner, PersonaIdSchema.parse(randomUUID()));

    expect(result).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessionPersonaId(session.sessionId)).toBe(persona.id);
  });

  it('이미 삭제된 페르소나를 다시 삭제하면 not_found다 (deleted_at은 처음 값 유지)', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, 'a');
    await repository.remove(owner, created.id);
    const before = await pool().query<{ deleted_at: Date }>('SELECT deleted_at FROM personas WHERE id = $1', [created.id]);

    const again = await repository.remove(owner, created.id);

    expect(again).toEqual({ ok: false, error: { kind: 'not_found' } });
    const after = await pool().query<{ deleted_at: Date }>('SELECT deleted_at FROM personas WHERE id = $1', [created.id]);
    expect(after.rows[0]?.deleted_at.getTime()).toBe(before.rows[0]?.deleted_at.getTime());
  });

  it('다른 사용자의 페르소나는 삭제할 수 없고 그 대화도 유지된다', async () => {
    const owner = await newOwner('example-owner-a');
    const other = await newOwner('example-owner-b');
    const theirs = await mustCreate(other, 'theirs');
    const session = await insertLinkedSession(other, theirs.id);

    const result = await repository.remove(owner, theirs.id);

    expect(result).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await repository.list(other)).toHaveLength(1);
    expect(await sessionPersonaId(session.sessionId)).toBe(theirs.id);
  });

  it('삭제한 뒤에도 기본 페르소나를 새로 지정할 수 있다 (삭제된 행이 유니크 슬롯을 점유하지 않는다)', async () => {
    const owner = await newOwner();
    const first = await mustCreate(owner, 'a', { isDefault: true });
    await repository.remove(owner, first.id);

    const second = await mustCreate(owner, 'b', { isDefault: true });

    expect(await defaultsOf(owner)).toEqual([second.id]);
  });
});

describe('동시성', () => {
  it('서로 다른 페르소나 5개에 대한 20개 동시 기본 설정은 오류 없이 끝나고 기본은 정확히 하나다', async () => {
    const owner = await newOwner();
    const created: PersonaRecord[] = [];
    for (let index = 0; index < 5; index += 1) {
      created.push(await mustCreate(owner, `p${String(index)}`));
    }

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_unused, index) => {
        const target = created[index % created.length];
        if (target === undefined) {
          throw new Error('unreachable');
        }
        return repository.update(owner, target.id, { isDefault: true });
      }),
    );

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    for (const result of results) {
      expect(result.status === 'fulfilled' && result.value.ok).toBe(true);
    }
    expect(await defaultsOf(owner)).toHaveLength(1);
    expect(await countRows(pool(), 'personas', 'is_default')).toBe(1);
  });

  it('20개 동시 기본 생성도 오류 없이 끝나고 기본은 정확히 하나다', async () => {
    const owner = await newOwner();

    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_unused, index) => repository.create(owner, { name: `c${String(index)}`, description: '', isDefault: true })),
    );

    expect(results.every((result) => result.status === 'fulfilled' && result.value.ok)).toBe(true);
    expect(await defaultsOf(owner)).toHaveLength(1);
    expect(await countRows(pool(), 'personas', 'deleted_at IS NULL')).toBe(20);
  });

  it('기본 설정, 기본 해제, 이름 변경을 섞어 동시에 실행해도 오류가 없고 기본은 많아야 하나다', async () => {
    const owner = await newOwner();
    const created: PersonaRecord[] = [];
    for (let index = 0; index < 4; index += 1) {
      created.push(await mustCreate(owner, `p${String(index)}`, { isDefault: index === 0 }));
    }

    const results = await Promise.allSettled(
      Array.from({ length: 24 }, (_unused, index) => {
        const target = created[index % created.length];
        if (target === undefined) {
          throw new Error('unreachable');
        }
        const patch = [{ isDefault: true }, { isDefault: false }, { name: `n${String(index)}` }][index % 3];
        return repository.update(owner, target.id, patch ?? { name: 'x' });
      }),
    );

    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    expect((await defaultsOf(owner)).length).toBeLessThanOrEqual(1);
  });

  it('삭제와 기본 설정이 경합해도 오류가 없고 삭제된 페르소나는 기본이 아니다 (CHECK 위반 없음)', async () => {
    const owner = await newOwner();

    for (let round = 0; round < 15; round += 1) {
      const target = await mustCreate(owner, `target-${String(round)}`);
      const sibling = await mustCreate(owner, `sibling-${String(round)}`, { isDefault: true });

      const results = await Promise.allSettled([
        repository.update(owner, target.id, { isDefault: true }),
        repository.remove(owner, target.id),
        repository.update(owner, target.id, { isDefault: true }),
        repository.update(owner, sibling.id, { isDefault: true }),
      ]);

      expect(results.map((result) => result.status), `round ${String(round)}`).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
      // 삭제는 정확히 한 번 성공한다
      const removeResult = results[1];
      expect(removeResult.status === 'fulfilled' && removeResult.value.ok).toBe(true);
      expect(await countRows(pool(), 'personas', 'deleted_at IS NOT NULL AND is_default')).toBe(0);
      expect((await defaultsOf(owner)).length).toBeLessThanOrEqual(1);
      expect((await repository.list(owner)).some((item) => item.id === target.id)).toBe(false);
    }
  });

  it('같은 페르소나를 동시에 삭제하면 정확히 하나만 성공하고 나머지는 not_found다', async () => {
    const owner = await newOwner();
    const created = await mustCreate(owner, 'a');
    await insertLinkedSession(owner, created.id);

    const results = await Promise.all(Array.from({ length: 8 }, () => repository.remove(owner, created.id)));

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(7);
  });
});
