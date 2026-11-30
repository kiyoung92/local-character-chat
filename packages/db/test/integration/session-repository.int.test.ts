import { randomUUID } from 'node:crypto';

import { CharacterIdSchema, MessageIdSchema, ModelProfileIdSchema, PersonaIdSchema, SessionIdSchema, UserIdSchema, ok } from '@lcc/shared';
import type { CharacterContent, CharacterId, MessageId, PersonaId, Result, SessionId, UserId } from '@lcc/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { createCharacterRepository, createDbClient, createPersonaRepository, createSessionRepository } from '../../src/index.js';
import type {
  CharacterRecord,
  CharacterRepository,
  CreateSessionData,
  MessageNotOnActivePath,
  PersonaRecord,
  PersonaRepository,
  SessionMessagePageOptions,
  SessionMessageRecord,
  SessionNotFound,
  SessionRecord,
  SessionRepository,
} from '../../src/index.js';
import * as schema from '../../src/schema/index.js';
import {
  countRows,
  insertMessage,
  insertUser,
  releaseClient,
  resetData,
  startMigratedDatabase,
  waitForLockWaiter,
} from './support.js';
import type { TestDatabase } from './support.js';

// 대화(세션) 저장소(Drizzle) 통합 테스트 (M1 I4):
// 생성(기본값/첫 인사/오류 우선순위), 잠금 SQL 텍스트, 생성 vs 페르소나 삭제/캐릭터 삭제/발행 경합, 모든 경로의 가시성,
// 목록 정렬/미리보기, 수정/삭제 의미, 활성 경로 재귀 조회

let database: TestDatabase;
let sessions: SessionRepository;
let characters: CharacterRepository;
let personas: PersonaRepository;

const QWEN = ModelProfileIdSchema.parse('qwen3-8b');
const MISTRAL = ModelProfileIdSchema.parse('mistral-nemo-12b');

function pool(): pg.Pool {
  return database.client.pool;
}

beforeAll(async () => {
  database = await startMigratedDatabase();
  sessions = createSessionRepository(database.client.db);
  characters = createCharacterRepository(database.client.db);
  personas = createPersonaRepository(database.client.db);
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
    exampleDialogs: [],
    systemPrompt: '예시 시스템 프롬프트',
    postHistoryInstructions: '예시 지시',
    lang: 'ko',
    ...overrides,
  };
}

async function mkCharacter(owner: UserId, name = '예시 캐릭터', overrides: Partial<CharacterContent> = {}): Promise<CharacterRecord> {
  return characters.create(owner, { name, content: content(overrides) });
}

async function publish(owner: UserId, id: CharacterId, base: number, overrides: Partial<CharacterContent> = {}): Promise<CharacterRecord> {
  const result = await characters.publishVersion(owner, id, base, content(overrides));
  if (!result.ok) {
    throw new Error(`publish failed: ${result.error.kind}`);
  }
  return result.value;
}

async function mkPersona(owner: UserId, name = '예시 페르소나'): Promise<PersonaRecord> {
  const result = await personas.create(owner, { name, description: '', isDefault: false });
  if (!result.ok) {
    throw new Error(`persona create failed: ${result.error.kind}`);
  }
  return result.value;
}

function createData(character: CharacterRecord, overrides: Partial<CreateSessionData> = {}): CreateSessionData {
  return {
    characterId: character.id,
    characterVersionNo: character.currentVersion.versionNo,
    personaId: null,
    modelProfileId: QWEN,
    greetingIndex: 0,
    ...overrides,
  };
}

async function mkSession(owner: UserId, character: CharacterRecord, overrides: Partial<CreateSessionData> = {}): Promise<SessionRecord> {
  const result = await sessions.create(owner, createData(character, overrides));
  if (!result.ok) {
    throw new Error(`session create failed: ${result.error.kind}`);
  }
  return result.value;
}

// 활성 경로 전체(기본 limit 200)를 배열로 돌려준다. 페이지 계약은 'listActivePath 페이지' 블록에서 따로 검증한다
async function listPath(
  owner: UserId,
  id: SessionId,
  options: SessionMessagePageOptions = { limit: 200 },
): Promise<Result<readonly SessionMessageRecord[], SessionNotFound | MessageNotOnActivePath>> {
  const page = await sessions.listActivePath(owner, id, options);
  return page.ok ? ok(page.value.items) : page;
}

// noUncheckedIndexedAccess를 피하는 인덱스 접근 (없으면 테스트 오류)
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`no item at ${String(index)}`);
  }
  return item;
}

function randomCharacterId(): CharacterId {
  return CharacterIdSchema.parse(randomUUID());
}

function randomPersonaId(): PersonaId {
  return PersonaIdSchema.parse(randomUUID());
}

function randomSessionId(): SessionId {
  return SessionIdSchema.parse(randomUUID());
}

interface SessionRow {
  readonly owner_id: string;
  readonly character_id: string;
  readonly character_version_id: string;
  readonly persona_id: string | null;
  readonly model_profile_id: string;
  readonly active_leaf_id: string | null;
  readonly title: string;
  readonly greeting_index: number;
  readonly last_active_at: Date;
  readonly deleted_at: Date | null;
}

async function sessionRow(id: string): Promise<SessionRow> {
  const result = await pool().query<SessionRow>(
    `SELECT owner_id, character_id, character_version_id, persona_id, model_profile_id, active_leaf_id, title,
            greeting_index, last_active_at, deleted_at
     FROM chat_sessions WHERE id = $1`,
    [id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('session row missing');
  }
  return row;
}

interface MessageRow {
  readonly id: string;
  readonly session_id: string;
  readonly parent_id: string | null;
  readonly role: string;
  readonly content: string;
  readonly status: string;
  readonly model_profile_id: string | null;
}

async function messageRows(sessionId: string): Promise<readonly MessageRow[]> {
  const result = await pool().query<MessageRow>(
    'SELECT id, session_id, parent_id, role, content, status, model_profile_id FROM messages WHERE session_id = $1 ORDER BY id',
    [sessionId],
  );
  return result.rows;
}

const OLD_TIMESTAMP = '2020-01-01T00:00:00.000Z';

async function setLastActiveAt(sessionId: string, at: string): Promise<void> {
  await pool().query('UPDATE chat_sessions SET last_active_at = $2 WHERE id = $1', [sessionId, at]);
}

// 이 시간 안에 끝나면 true, 아직 대기 중이면 false (대기 중인 프라미스는 그대로 둔다)
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  const pending = Symbol('pending');
  const outcome = await Promise.race([promise.then(() => 'settled' as const), new Promise<typeof pending>((resolve) => {
      setTimeout(() => {
        resolve(pending);
      }, ms);
    })]);
  return outcome !== pending;
}

interface WideRepositories {
  readonly sessions: SessionRepository;
  readonly characters: CharacterRepository;
  readonly personas: PersonaRepository;
}

// 경합 테스트 전용 넓은 풀. 공용 풀(max 4)에서는 drizzle transaction()이 첫 await 전에 pool.connect()를 호출하고
// pg-pool 대기열이 FIFO라, 먼저 넘긴 20개 호출이 뒤의 20개보다 항상 앞서 실행되어 같은 대상에 대한 경합이 사라진다.
// 동시 호출 수 이상의 연결을 허용해 모든 호출이 즉시 각자 연결을 받게 한다.
async function withWideRepositories<T>(connections: number, run: (repositories: WideRepositories) => Promise<T>): Promise<T> {
  const wide = createDbClient(database.postgres.url, {
    max: connections,
    connectionTimeoutMillis: 15_000,
    applicationName: 'lcc-db-test-wide',
  });
  try {
    return await run({
      sessions: createSessionRepository(wide.db),
      characters: createCharacterRepository(wide.db),
      personas: createPersonaRepository(wide.db),
    });
  } finally {
    await wide.close();
  }
}

describe('create: 기본값과 고정 버전 (AC1)', () => {
  it('페르소나/모델/첫 인사를 생략한 기본 생성은 빈 제목, 첫 인사 0, 현재 버전에 고정된 세션을 만든다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { lang: 'en' });

    const created = await sessions.create(owner, createData(character));

    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }
    const record = created.value;
    expect(record).toMatchObject({
      title: '',
      greetingIndex: 0,
      modelProfileId: 'qwen3-8b',
      character: { id: character.id, name: '예시 캐릭터' },
      characterVersion: { id: character.currentVersion.id, versionNo: 1, lang: 'en' },
      persona: null,
    });
    expect(record.lastActiveAt).toBeInstanceOf(Date);
    expect(record.createdAt).toBeInstanceOf(Date);
    const row = await sessionRow(record.id);
    expect(row).toMatchObject({
      owner_id: owner,
      character_id: character.id,
      character_version_id: character.currentVersion.id,
      persona_id: null,
      model_profile_id: 'qwen3-8b',
      title: '',
      greeting_index: 0,
      deleted_at: null,
    });
  });

  it('페르소나와 모델을 지정하면 그대로 저장하고 응답에 페르소나 참조가 들어 있다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersona(owner, '예시 페르소나');

    const record = await mkSession(owner, character, { personaId: persona.id, modelProfileId: MISTRAL });

    expect(record.persona).toEqual({ id: persona.id, name: '예시 페르소나' });
    expect(record.modelProfileId).toBe('mistral-nemo-12b');
    expect((await sessionRow(record.id)).persona_id).toBe(persona.id);
  });

  it('발행된 새 버전이 현재 버전이면 그 버전 ID에 고정한다 (이전 버전이 아니다)', async () => {
    const owner = await newOwner();
    const v1 = await mkCharacter(owner);
    const v2 = await publish(owner, v1.id, 1, { greeting: '버전 2 첫 인사' });

    const record = await mkSession(owner, v2);

    expect(record.characterVersion).toMatchObject({ id: v2.currentVersion.id, versionNo: 2 });
    expect(record.characterVersion.id).not.toBe(v1.currentVersion.id);
    expect((await messageRows(record.id))[0]?.content).toBe('버전 2 첫 인사');
  });

  it('같은 캐릭터로 여러 대화를 만들 수 있고 서로 다른 ID를 받는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);

    const first = await mkSession(owner, character);
    const second = await mkSession(owner, character);

    expect(first.id).not.toBe(second.id);
    expect(await countRows(pool(), 'chat_sessions')).toBe(2);
  });

  it('생성은 last_active_at을 현재 시각 근처로 두고 created_at과 같은 기본값을 쓴다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);

    const record = await mkSession(owner, character);

    expect(Math.abs(Date.now() - record.createdAt.getTime())).toBeLessThan(60_000);
    expect(Math.abs(record.lastActiveAt.getTime() - record.createdAt.getTime())).toBeLessThan(5_000);
  });
});

describe('create: 첫 인사 메시지 (AC2, AC3)', () => {
  it('첫 인사를 원문 그대로 루트 assistant 메시지로 저장하고 active_leaf_id를 같은 트랜잭션에서 설정한다 ({{char}} 미치환)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '{{char}}: 안녕, {{user}}!\n두 번째 줄' });

    const record = await mkSession(owner, character);

    const rows = await messageRows(record.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      session_id: record.id,
      parent_id: null,
      role: 'assistant',
      content: '{{char}}: 안녕, {{user}}!\n두 번째 줄',
      status: 'complete',
      model_profile_id: null,
    });
    expect((await sessionRow(record.id)).active_leaf_id).toBe(rows[0]?.id);
  });

  it('메시지 ID는 UUIDv7이다 (version 니블 7)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);

    const record = await mkSession(owner, character);

    const [message] = await messageRows(record.id);
    expect(message?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('greetingIndex 1은 첫 대체 인사, 2는 둘째 대체 인사를 고르고 index를 그대로 저장한다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '기본 인사', alternateGreetings: ['대체 A', '대체 B', '대체 C'] });

    const first = await mkSession(owner, character, { greetingIndex: 1 });
    const second = await mkSession(owner, character, { greetingIndex: 2 });
    const third = await mkSession(owner, character, { greetingIndex: 3 });

    expect((await messageRows(first.id))[0]?.content).toBe('대체 A');
    expect((await messageRows(second.id))[0]?.content).toBe('대체 B');
    expect((await messageRows(third.id))[0]?.content).toBe('대체 C');
    expect([first.greetingIndex, second.greetingIndex, third.greetingIndex]).toEqual([1, 2, 3]);
    expect((await sessionRow(second.id)).greeting_index).toBe(2);
  });

  it('고정한 버전의 대체 인사를 쓴다 (캐릭터가 이후 발행되어도 세션은 생성 시점 버전 기준)', async () => {
    const owner = await newOwner();
    const v1 = await mkCharacter(owner, '예시 캐릭터', { alternateGreetings: ['v1 대체'] });
    const v2 = await publish(owner, v1.id, 1, { alternateGreetings: ['v2 대체 1', 'v2 대체 2'] });

    const record = await mkSession(owner, v2, { greetingIndex: 2 });

    expect((await messageRows(record.id))[0]?.content).toBe('v2 대체 2');
  });

  it.each([
    ['빈 첫 인사', ''],
    ['공백뿐인 첫 인사', '  '],
    ['개행/탭뿐인 첫 인사', '\n\t \n'],
  ])('%s는 메시지를 만들지 않고 active_leaf_id는 NULL이다 (AC3)', async (_label, greeting) => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting });

    const record = await mkSession(owner, character);

    expect(await messageRows(record.id)).toHaveLength(0);
    expect((await sessionRow(record.id)).active_leaf_id).toBeNull();
    expect(await listPath(owner, record.id)).toEqual({ ok: true, value: [] });
    expect((await sessions.list(owner, { limit: 10 }))[0]?.lastMessagePreview).toBeNull();
  });

  it('첫 인사는 비어 있어도 대체 인사를 고르면 그 대체 인사로 메시지를 만든다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '', alternateGreetings: ['대체 인사'] });

    const record = await mkSession(owner, character, { greetingIndex: 1 });

    expect((await messageRows(record.id)).map((row) => row.content)).toEqual(['대체 인사']);
  });

  it('공백뿐인 대체 인사를 고르면 메시지를 만들지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { alternateGreetings: ['  '] });

    const record = await mkSession(owner, character, { greetingIndex: 1 });

    expect(await messageRows(record.id)).toHaveLength(0);
    expect((await sessionRow(record.id)).active_leaf_id).toBeNull();
  });

  it('앞뒤 공백이 있는 첫 인사는 trim 없이 원문 그대로 저장한다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '  앞뒤 공백  ' });

    const record = await mkSession(owner, character);

    expect((await messageRows(record.id))[0]?.content).toBe('  앞뒤 공백  ');
  });
});

describe('create: 오류와 우선순위 (AC4, AC5, AC6)', () => {
  it('greetingIndex가 고정 버전의 대체 인사 개수를 넘으면 greeting_out_of_range이고 아무것도 쓰지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { alternateGreetings: ['A', 'B'] });

    const beyond = await sessions.create(owner, createData(character, { greetingIndex: 3 }));
    const far = await sessions.create(owner, createData(character, { greetingIndex: 20 }));

    expect(beyond).toEqual({ ok: false, error: { kind: 'greeting_out_of_range' } });
    expect(far).toEqual({ ok: false, error: { kind: 'greeting_out_of_range' } });
    expect(await countRows(pool(), 'chat_sessions')).toBe(0);
    expect(await countRows(pool(), 'messages')).toBe(0);
  });

  it('경계: index가 대체 인사 개수와 같으면 성공하고 하나 넘으면 실패한다. 대체 인사가 없으면 index 1부터 실패한다', async () => {
    const owner = await newOwner();
    const withTwo = await mkCharacter(owner, '둘', { alternateGreetings: ['A', 'B'] });
    const none = await mkCharacter(owner, '없음', { alternateGreetings: [] });

    expect((await sessions.create(owner, createData(withTwo, { greetingIndex: 2 }))).ok).toBe(true);
    expect((await sessions.create(owner, createData(withTwo, { greetingIndex: 3 }))).ok).toBe(false);
    expect((await sessions.create(owner, createData(none, { greetingIndex: 0 }))).ok).toBe(true);
    expect(await sessions.create(owner, createData(none, { greetingIndex: 1 }))).toEqual({ ok: false, error: { kind: 'greeting_out_of_range' } });
  });

  it('없는 캐릭터, 삭제된 캐릭터, 다른 소유자의 캐릭터는 character_not_found다', async () => {
    const owner = await newOwner();
    const other = await newOwner('example-other');
    const character = await mkCharacter(owner);
    const deleted = await mkCharacter(owner, '삭제될 캐릭터');
    await characters.remove(owner, deleted.id);

    const missing = await sessions.create(owner, createData(character, { characterId: randomCharacterId() }));
    const afterDelete = await sessions.create(owner, createData(deleted));
    const foreign = await sessions.create(other, createData(character));

    for (const result of [missing, afterDelete, foreign]) {
      expect(result).toEqual({ ok: false, error: { kind: 'character_not_found' } });
    }
    expect(await countRows(pool(), 'chat_sessions')).toBe(0);
  });

  it('없는 페르소나, 삭제된 페르소나, 다른 소유자의 페르소나는 persona_not_found다', async () => {
    const owner = await newOwner();
    const other = await newOwner('example-other');
    const character = await mkCharacter(owner);
    const deleted = await mkPersona(owner, '삭제될 페르소나');
    await personas.remove(owner, deleted.id);
    const foreign = await mkPersona(other, '남의 페르소나');

    const results = await Promise.all([
      sessions.create(owner, createData(character, { personaId: randomPersonaId() })),
      sessions.create(owner, createData(character, { personaId: deleted.id })),
      sessions.create(owner, createData(character, { personaId: foreign.id })),
    ]);

    for (const result of results) {
      expect(result).toEqual({ ok: false, error: { kind: 'persona_not_found' } });
    }
    expect(await countRows(pool(), 'chat_sessions')).toBe(0);
    expect(await countRows(pool(), 'messages')).toBe(0);
  });

  it('characterVersionNo가 현재 버전과 다르면 version_conflict이고 아무것도 쓰지 않는다 (낮은 번호와 높은 번호 모두)', async () => {
    const owner = await newOwner();
    const v1 = await mkCharacter(owner);
    const v2 = await publish(owner, v1.id, 1);

    const stale = await sessions.create(owner, createData(v2, { characterVersionNo: 1 }));
    const ahead = await sessions.create(owner, createData(v2, { characterVersionNo: 3 }));

    expect(stale).toEqual({ ok: false, error: { kind: 'version_conflict' } });
    expect(ahead).toEqual({ ok: false, error: { kind: 'version_conflict' } });
    expect(await countRows(pool(), 'chat_sessions')).toBe(0);
    expect(await countRows(pool(), 'messages')).toBe(0);
  });

  it('오류 우선순위: character 404 > 409 > greetingIndex 400 > persona 404', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { alternateGreetings: [] });
    const ghostPersona = randomPersonaId();

    // 캐릭터가 없으면 나머지가 모두 틀려도 character_not_found
    expect(await sessions.create(owner, { ...createData(character, { characterVersionNo: 9, greetingIndex: 5, personaId: ghostPersona }), characterId: randomCharacterId() })).toEqual({
      ok: false,
      error: { kind: 'character_not_found' },
    });
    // 버전 불일치 > 첫 인사 범위 > 페르소나
    expect(await sessions.create(owner, createData(character, { characterVersionNo: 9, greetingIndex: 5, personaId: ghostPersona }))).toEqual({
      ok: false,
      error: { kind: 'version_conflict' },
    });
    expect(await sessions.create(owner, createData(character, { greetingIndex: 5, personaId: ghostPersona }))).toEqual({
      ok: false,
      error: { kind: 'greeting_out_of_range' },
    });
    expect(await sessions.create(owner, createData(character, { personaId: ghostPersona }))).toEqual({
      ok: false,
      error: { kind: 'persona_not_found' },
    });
  });

  it('current_version_id가 null인 캐릭터는 불변식 오류로 던진다 (404/409로 위장하지 않는다)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    await pool().query('UPDATE characters SET current_version_id = NULL WHERE id = $1', [character.id]);

    await expect(sessions.create(owner, createData(character))).rejects.toThrow(/no current version/);
    expect(await countRows(pool(), 'chat_sessions')).toBe(0);
  });
});

describe('create: 잠금 SQL 텍스트 (AC8)', () => {
  // 실제로 내보내는 SQL을 기록한다 (drizzle logger). 잠금 절/순서/조인이 바뀌면 이 테스트가 실패한다.
  function recordingRepository(statements: string[]): SessionRepository {
    const recordingDb = drizzle({
      client: pool(),
      schema,
      logger: {
        logQuery: (query: string): void => {
          statements.push(query);
        },
      },
    });
    return createSessionRepository(recordingDb);
  }

  const ANY_LOCK = /\bfor\s+(?:no\s+key\s+update|key\s+share|share|update)\b/i;

  it('페르소나가 있으면 characters … for share 다음에 personas … for share 순서로 잠그고, 조인이 없으며 key share/update는 쓰지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersona(owner);
    const statements: string[] = [];

    const result = await recordingRepository(statements).create(owner, createData(character, { personaId: persona.id }));

    expect(result.ok).toBe(true);
    const locking = statements.filter((statement) => ANY_LOCK.test(statement));
    expect(locking).toHaveLength(2);
    const [characterLock, personaLock] = locking;
    expect(characterLock).toMatch(/from "characters"/i);
    expect(characterLock).toMatch(/\bfor share\b/i);
    expect(personaLock).toMatch(/from "personas"/i);
    expect(personaLock).toMatch(/\bfor share\b/i);
    for (const statement of locking) {
      expect(statement).not.toMatch(/\bjoin\b/i);
      expect(statement).not.toMatch(/\bfor key share\b/i);
      expect(statement).not.toMatch(/\bfor (no key )?update\b/i);
      expect(statement.trimStart().toLowerCase().startsWith('select')).toBe(true);
    }
    // 단일 테이블: 잠금 문장에는 다른 테이블이 등장하지 않는다
    expect(characterLock).not.toMatch(/"personas"|"character_versions"|"chat_sessions"/);
    expect(personaLock).not.toMatch(/"characters"|"character_versions"|"chat_sessions"/);
    // 잠금 순서: 캐릭터가 먼저, 페르소나가 나중
    expect(statements.indexOf(characterLock ?? '')).toBeLessThan(statements.indexOf(personaLock ?? ''));
    // 두 잠금 문장이 모두 세션 INSERT보다 먼저다
    const insertIndex = statements.findIndex((statement) => /^insert into "chat_sessions"/i.test(statement.trimStart()));
    expect(insertIndex).toBeGreaterThan(statements.indexOf(personaLock ?? ''));
  });

  it('페르소나가 없으면 잠금 SELECT는 characters 하나뿐이고 personas는 건드리지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const statements: string[] = [];

    const result = await recordingRepository(statements).create(owner, createData(character));

    expect(result.ok).toBe(true);
    const locking = statements.filter((statement) => ANY_LOCK.test(statement));
    expect(locking).toHaveLength(1);
    expect(locking[0]).toMatch(/from "characters"/i);
    expect(locking[0]).toMatch(/\bfor share\b/i);
    // 잠금 문장이 아닌 읽기(LEFT JOIN personas)는 있을 수 있지만 personas 잠금 문장은 없다
    expect(locking.some((statement) => /from "personas"/i.test(statement))).toBe(false);
  });

  it('버전은 잠금 문장과 별도 문장으로 읽는다 (잠금 SELECT에 character_versions 조인 없음)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const statements: string[] = [];

    await recordingRepository(statements).create(owner, createData(character));

    const lockIndex = statements.findIndex((statement) => ANY_LOCK.test(statement));
    const versionRead = statements.findIndex((statement, index) => index > lockIndex && /from "character_versions"/i.test(statement));
    expect(lockIndex).toBeGreaterThanOrEqual(0);
    expect(versionRead).toBeGreaterThan(lockIndex);
    expect(statements[lockIndex]).not.toMatch(/character_versions/i);
  });

  it('대조군: 잠금 감지 정규식은 발행의 for no key update와 for key share를 구분한다 (이 테스트가 잠금 모드를 실제로 구분한다)', () => {
    expect(ANY_LOCK.test('select 1 from "characters" for no key update')).toBe(true);
    expect(/\bfor share\b/i.test('select 1 from "characters" for key share')).toBe(false);
    expect(/\bfor share\b/i.test('select 1 from "characters" for share')).toBe(true);
  });
});

describe('create vs 페르소나 삭제 (AC9)', () => {
  it('삭제 트랜잭션(UPDATE personas)이 열려 있으면 생성은 기다리고, 커밋 후 persona_not_found이며 세션이 남지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersona(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('UPDATE personas SET deleted_at = now(), updated_at = now() WHERE id = $1', [persona.id]);

      const waiting = sessions.create(owner, createData(character, { personaId: persona.id }));
      await waitForLockWaiter(pool());
      await holder.query('COMMIT');
      const result = await waiting;

      expect(result).toEqual({ ok: false, error: { kind: 'persona_not_found' } });
    } finally {
      await releaseClient(holder);
    }
    expect(await countRows(pool(), 'chat_sessions')).toBe(0);
    expect(await countRows(pool(), 'messages')).toBe(0);
  });

  it('생성이 persona FOR SHARE를 쥐고 있으면 삭제(personaRepository.remove)가 기다리고, 삭제는 그 사이 만든 세션의 persona_id도 NULL로 만든다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersona(owner);
    const holder = await pool().connect();
    try {
      // 생성 트랜잭션이 쥐는 잠금과 같은 모드
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM personas WHERE id = $1 FOR SHARE', [persona.id]);

      const removing = personas.remove(owner, persona.id);
      await waitForLockWaiter(pool());
      // 삭제가 기다리는 동안 생성 트랜잭션이 이 페르소나로 세션을 만든다
      const inserted = await holder.query<{ id: string }>(
        "INSERT INTO chat_sessions (owner_id, character_id, character_version_id, persona_id, model_profile_id) VALUES ($1, $2, $3, $4, 'qwen3-8b') RETURNING id",
        [owner, character.id, character.currentVersion.id, persona.id],
      );
      await holder.query('COMMIT');
      const removed = await removing;

      expect(removed).toEqual({ ok: true, value: undefined });
      const sessionId = inserted.rows[0]?.id;
      expect(sessionId).toBeDefined();
      expect((await sessionRow(sessionId ?? '')).persona_id).toBeNull();
    } finally {
      await releaseClient(holder);
    }
    const deleted = await pool().query<{ deleted_at: Date | null }>('SELECT deleted_at FROM personas WHERE id = $1', [persona.id]);
    expect(deleted.rows[0]?.deleted_at).toBeInstanceOf(Date);
    expect(await countRows(pool(), 'chat_sessions', 'persona_id IS NOT NULL')).toBe(0);
  });

  it('대조군: FOR KEY SHARE는 삭제를 막지 않는다 (그래서 생성은 FOR SHARE를 쓴다)', async () => {
    const owner = await newOwner();
    const persona = await mkPersona(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM personas WHERE id = $1 FOR KEY SHARE', [persona.id]);

      const removing = personas.remove(owner, persona.id);
      const settled = await settlesWithin(removing, 5_000);

      expect(settled).toBe(true);
      expect(await removing).toEqual({ ok: true, value: undefined });
    } finally {
      await releaseClient(holder);
    }
  });

  it('대조군: FOR SHARE는 삭제를 막는다 (같은 조건에서 5초 안에 끝나지 않고 커밋 후 끝난다)', async () => {
    const owner = await newOwner();
    const persona = await mkPersona(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM personas WHERE id = $1 FOR SHARE', [persona.id]);

      const removing = personas.remove(owner, persona.id);
      const settledWhileHeld = await settlesWithin(removing, 750);
      expect(settledWhileHeld).toBe(false);

      await holder.query('COMMIT');
      expect(await removing).toEqual({ ok: true, value: undefined });
    } finally {
      await releaseClient(holder);
    }
  });

  it('생성끼리는 서로 막지 않는다: 한쪽이 persona/character FOR SHARE를 쥐어도 다른 생성은 끝난다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersona(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR SHARE', [character.id]);
      await holder.query('SELECT id FROM personas WHERE id = $1 FOR SHARE', [persona.id]);

      const creating = sessions.create(owner, createData(character, { personaId: persona.id }));

      expect(await settlesWithin(creating, 5_000)).toBe(true);
      expect((await creating).ok).toBe(true);
    } finally {
      await releaseClient(holder);
    }
  });

  it('20쌍(생성 + 같은 페르소나 삭제)을 동시에 실행해도 거부(데드락 40P01 포함)가 없고 삭제된 페르소나를 가리키는 세션이 없다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const targets = await Promise.all(Array.from({ length: 20 }, (_unused, index) => mkPersona(owner, `동시 ${String(index)}`)));

    // 대상마다 (생성, 삭제)를 번갈아 시작한다. 넓은 풀이라 40개 호출이 동시에 각자 연결을 받아 같은 페르소나에 대한 생성과 삭제가 실제로 겹친다.
    // 어느 쪽이 먼저 이기는지는 정해져 있지 않으므로 결과 구성은 단언하지 않고 불변식만 확인한다.
    const [creates, removes] = await withWideRepositories(targets.length * 2, async (wide) => {
      const started = {
        creates: [] as Promise<Awaited<ReturnType<SessionRepository['create']>>>[],
        removes: [] as Promise<Awaited<ReturnType<PersonaRepository['remove']>>>[],
      };
      for (const persona of targets) {
        started.creates.push(wide.sessions.create(owner, createData(character, { personaId: persona.id })));
        started.removes.push(wide.personas.remove(owner, persona.id));
      }
      return Promise.all([Promise.allSettled(started.creates), Promise.allSettled(started.removes)]);
    });
    const settled = [...creates, ...removes];

    const rejected = settled.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []));
    expect(rejected).toEqual([]);
    expect(creates).toHaveLength(20);
    expect(removes).toHaveLength(20);
    for (const result of creates) {
      const value = result.status === 'fulfilled' ? result.value : undefined;
      // 생성: 성공 또는 persona_not_found만 허용
      expect(value?.ok === true || (value?.ok === false && value.error.kind === 'persona_not_found'), JSON.stringify(value)).toBe(true);
    }
    for (const result of removes) {
      expect(result.status === 'fulfilled' && result.value.ok, JSON.stringify(result)).toBe(true);
    }
    const dangling = await pool().query<{ count: string }>(
      `SELECT count(*)::text AS count FROM chat_sessions s JOIN personas p ON p.id = s.persona_id WHERE p.deleted_at IS NOT NULL`,
    );
    expect(dangling.rows[0]?.count).toBe('0');
    expect(await countRows(pool(), 'personas', 'deleted_at IS NOT NULL')).toBe(20);
  });
});

describe('create vs 캐릭터 삭제 (AC10)', () => {
  it('삭제 트랜잭션(UPDATE characters)이 열려 있으면 생성은 기다리고, 커밋 후 character_not_found이며 세션이 남지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('UPDATE characters SET deleted_at = now(), updated_at = now() WHERE id = $1', [character.id]);

      const waiting = sessions.create(owner, createData(character));
      await waitForLockWaiter(pool());
      await holder.query('COMMIT');
      const result = await waiting;

      expect(result).toEqual({ ok: false, error: { kind: 'character_not_found' } });
    } finally {
      await releaseClient(holder);
    }
    expect(await countRows(pool(), 'chat_sessions')).toBe(0);
    expect(await countRows(pool(), 'messages')).toBe(0);
  });

  it('생성이 character FOR SHARE를 쥐고 있으면 삭제가 기다리고, 커밋 후 삭제가 성공하며 그 세션은 보이지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const holder = await pool().connect();
    let sessionId: string | undefined;
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR SHARE', [character.id]);

      const removing = characters.remove(owner, character.id);
      await waitForLockWaiter(pool());
      const inserted = await holder.query<{ id: string }>(
        "INSERT INTO chat_sessions (owner_id, character_id, character_version_id, model_profile_id) VALUES ($1, $2, $3, 'qwen3-8b') RETURNING id",
        [owner, character.id, character.currentVersion.id],
      );
      sessionId = inserted.rows[0]?.id;
      await holder.query('COMMIT');

      expect(await removing).toEqual({ ok: true, value: undefined });
    } finally {
      await releaseClient(holder);
    }
    expect(sessionId).toBeDefined();
    expect(await sessions.list(owner, { limit: 10 })).toEqual([]);
    expect(await sessions.get(owner, SessionIdSchema.parse(sessionId))).toEqual({ ok: false, error: { kind: 'not_found' } });
  });

  it('20쌍(생성 + 같은 캐릭터 삭제)을 동시에 실행해도 거부가 없고, 삭제된 캐릭터의 세션은 목록/조회에서 보이지 않는다', async () => {
    const owner = await newOwner();
    const persona = await mkPersona(owner);
    const targets = await Promise.all(Array.from({ length: 20 }, (_unused, index) => mkCharacter(owner, `동시 ${String(index)}`)));

    // 대상마다 (생성, 삭제)를 번갈아 시작하고 넓은 풀에서 동시에 실행해 같은 캐릭터에 대한 생성과 삭제가 실제로 겹치게 한다
    const [creates, removes] = await withWideRepositories(targets.length * 2, async (wide) => {
      const started = {
        creates: [] as Promise<Awaited<ReturnType<SessionRepository['create']>>>[],
        removes: [] as Promise<Awaited<ReturnType<CharacterRepository['remove']>>>[],
      };
      for (const character of targets) {
        started.creates.push(wide.sessions.create(owner, createData(character, { personaId: persona.id })));
        started.removes.push(wide.characters.remove(owner, character.id));
      }
      return Promise.all([Promise.allSettled(started.creates), Promise.allSettled(started.removes)]);
    });
    const settled = [...creates, ...removes];

    const rejected = settled.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []));
    expect(rejected).toEqual([]);
    expect(creates).toHaveLength(20);
    expect(removes).toHaveLength(20);
    const createdIds: SessionId[] = [];
    for (const result of creates) {
      const value = result.status === 'fulfilled' ? result.value : undefined;
      expect(value?.ok === true || (value?.ok === false && value.error.kind === 'character_not_found'), JSON.stringify(value)).toBe(true);
      if (value?.ok === true) {
        createdIds.push(value.value.id);
      }
    }
    for (const result of removes) {
      expect(result.status === 'fulfilled' && result.value.ok, JSON.stringify(result)).toBe(true);
    }
    expect(await sessions.list(owner, { limit: 200 })).toEqual([]);
    for (const id of createdIds) {
      expect(await sessions.get(owner, id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    }
    expect(await countRows(pool(), 'characters', 'deleted_at IS NOT NULL')).toBe(20);
  });
});

describe('create vs 발행 (AC11)', () => {
  // 발행 트랜잭션이 열린 상태를 만든다: FOR NO KEY UPDATE + v2 삽입 + current_version_id 이동 (커밋 전)
  async function startOpenPublish(character: CharacterRecord): Promise<pg.PoolClient> {
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR NO KEY UPDATE', [character.id]);
      const inserted = await holder.query<{ id: string }>(
        "INSERT INTO character_versions (character_id, version_no, lang, greeting, prompt_hash) VALUES ($1, 2, 'ko', '버전 2 첫 인사', 'v2-hash') RETURNING id",
        [character.id],
      );
      await holder.query('UPDATE characters SET current_version_id = $2, updated_at = now() WHERE id = $1', [character.id, inserted.rows[0]?.id]);
      return holder;
    } catch (error: unknown) {
      await releaseClient(holder);
      throw error;
    }
  }

  it('발행이 열려 있는 동안 versionNo 1로 만들면 기다렸다가 version_conflict다 (not_found가 아니다)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const holder = await startOpenPublish(character);
    try {
      const waiting = sessions.create(owner, createData(character, { characterVersionNo: 1 }));
      await waitForLockWaiter(pool());
      await holder.query('COMMIT');

      expect(await waiting).toEqual({ ok: false, error: { kind: 'version_conflict' } });
    } finally {
      await releaseClient(holder);
    }
    expect(await countRows(pool(), 'chat_sessions')).toBe(0);
  });

  it('발행이 열려 있는 동안 versionNo 2로 만들면 기다렸다가 새 버전(v2)에 고정되어 성공한다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const holder = await startOpenPublish(character);
    let result: Awaited<ReturnType<SessionRepository['create']>>;
    try {
      const waiting = sessions.create(owner, createData(character, { characterVersionNo: 2 }));
      await waitForLockWaiter(pool());
      await holder.query('COMMIT');
      result = await waiting;
    } finally {
      await releaseClient(holder);
    }

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.characterVersion.versionNo).toBe(2);
      const current = await characters.get(owner, character.id);
      expect(current.ok && result.value.characterVersion.id === current.value.currentVersion.id).toBe(true);
      expect((await messageRows(result.value.id))[0]?.content).toBe('버전 2 첫 인사');
    }
  });

  it('생성이 character FOR SHARE를 쥐고 있으면 발행(publishVersion)이 기다리고, 커밋 후 성공한다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const holder = await pool().connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM characters WHERE id = $1 FOR SHARE', [character.id]);

      const publishing = characters.publishVersion(owner, character.id, 1, content({ description: '대기하던 발행' }));
      expect(await settlesWithin(publishing, 750)).toBe(false);
      await waitForLockWaiter(pool());
      await holder.query('COMMIT');
      const result = await publishing;

      expect(result.ok && result.value.currentVersion.versionNo).toBe(2);
    } finally {
      await releaseClient(holder);
    }
  });

  it('생성 20개와 발행 1개를 동시에 실행하면 거부가 없고, 성공한 생성은 요청한 버전에, 나머지는 version_conflict다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const requested = Array.from({ length: 20 }, (_unused, index) => (index % 2 === 0 ? 1 : 2));

    // 발행을 생성 20개의 한가운데(10번째 뒤)에 끼워 시작하고 넓은 풀에서 동시에 실행한다.
    // 공용 풀(max 4)에서는 마지막에 넘긴 발행이 대기열 맨 뒤라 모든 생성이 끝난 뒤에야 시작한다.
    const publishAt = 10;
    const [creates, publishing] = await withWideRepositories(requested.length + 1, async (wide) => {
      const started = {
        creates: [] as Promise<Awaited<ReturnType<SessionRepository['create']>>>[],
        publishing: [] as Promise<Awaited<ReturnType<CharacterRepository['publishVersion']>>>[],
      };
      for (const [index, versionNo] of requested.entries()) {
        if (index === publishAt) {
          started.publishing.push(wide.characters.publishVersion(owner, character.id, 1, content({ greeting: '동시 발행 첫 인사' })));
        }
        started.creates.push(wide.sessions.create(owner, createData(character, { characterVersionNo: versionNo })));
      }
      return Promise.all([Promise.allSettled(started.creates), Promise.allSettled(started.publishing)]);
    });
    const settled = [...creates, ...publishing];
    const published = publishing[0];

    const rejected = settled.flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []));
    expect(rejected).toEqual([]);
    expect(creates).toHaveLength(20);
    expect(published?.status === 'fulfilled' && published.value.ok).toBe(true);
    for (const [index, versionNo] of requested.entries()) {
      const result = creates[index];
      const value = result?.status === 'fulfilled' ? result.value : undefined;
      if (value === undefined) {
        throw new Error('missing outcome');
      }
      if (value.ok) {
        expect(value.value.characterVersion.versionNo).toBe(versionNo);
      } else {
        expect(value.error).toEqual({ kind: 'version_conflict' });
      }
    }
    // 발행이 끝난 뒤에는 versionNo 2 생성이 성공한다
    const afterPublish = await sessions.create(owner, createData(character, { characterVersionNo: 2 }));
    expect(afterPublish.ok).toBe(true);
  });
});

describe('가시성: 모든 경로에서 삭제된 대화와 삭제된 캐릭터의 대화를 숨긴다 (AC13)', () => {
  it('캐릭터를 삭제하면 그 대화는 list/get/update/remove/listActivePath에서 모두 not_found(또는 제외)다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const alive = await mkCharacter(owner, '살아 있는 캐릭터');
    const hidden = await mkSession(owner, character);
    const visible = await mkSession(owner, alive);
    await characters.remove(owner, character.id);

    expect((await sessions.list(owner, { limit: 200 })).map((item) => item.id)).toEqual([visible.id]);
    expect(await sessions.list(owner, { characterId: character.id, limit: 200 })).toEqual([]);
    expect(await sessions.get(owner, hidden.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.update(owner, hidden.id, { title: '바꾸기' })).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.update(owner, hidden.id, { modelProfileId: MISTRAL })).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.remove(owner, hidden.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await listPath(owner, hidden.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    // 거부된 변경은 행을 바꾸지 않는다
    const row = await sessionRow(hidden.id);
    expect(row.title).toBe('');
    expect(row.model_profile_id).toBe('qwen3-8b');
    expect(row.deleted_at).toBeNull();
  });

  it('삭제된 대화는 list/get/update/remove/listActivePath에서 모두 not_found(또는 제외)다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const gone = await mkSession(owner, character);
    const kept = await mkSession(owner, character);
    expect(await sessions.remove(owner, gone.id)).toEqual({ ok: true, value: undefined });

    expect((await sessions.list(owner, { limit: 200 })).map((item) => item.id)).toEqual([kept.id]);
    expect(await sessions.get(owner, gone.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.update(owner, gone.id, { title: '바꾸기' })).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await listPath(owner, gone.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect((await sessionRow(gone.id)).title).toBe('');
  });

  it('다른 소유자의 대화는 모든 경로에서 not_found이고 목록에 없다', async () => {
    const owner = await newOwner();
    const other = await newOwner('example-other');
    const character = await mkCharacter(owner);
    const mine = await mkSession(owner, character);

    expect(await sessions.list(other, { limit: 200 })).toEqual([]);
    expect(await sessions.list(other, { characterId: character.id, limit: 200 })).toEqual([]);
    expect(await sessions.get(other, mine.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.update(other, mine.id, { title: '남의 것' })).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.remove(other, mine.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await listPath(other, mine.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect((await sessionRow(mine.id)).deleted_at).toBeNull();
  });

  it('없는 ID는 모든 경로에서 not_found다', async () => {
    const owner = await newOwner();
    const id = randomSessionId();

    expect(await sessions.get(owner, id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.update(owner, id, { title: 'x' })).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.remove(owner, id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await listPath(owner, id)).toEqual({ ok: false, error: { kind: 'not_found' } });
  });

  it('페르소나 대화 수: 대화 soft delete와 캐릭터 삭제 후 줄어든다', async () => {
    const owner = await newOwner();
    const first = await mkCharacter(owner, '첫째');
    const second = await mkCharacter(owner, '둘째');
    const persona = await mkPersona(owner);
    const a = await mkSession(owner, first, { personaId: persona.id });
    await mkSession(owner, first, { personaId: persona.id });
    await mkSession(owner, second, { personaId: persona.id });
    const count = async (): Promise<number | undefined> => (await personas.list(owner)).find((item) => item.id === persona.id)?.sessionCount;
    expect(await count()).toBe(3);

    await sessions.remove(owner, a.id);
    expect(await count()).toBe(2);

    await characters.remove(owner, second.id);
    expect(await count()).toBe(1);

    await characters.remove(owner, first.id);
    expect(await count()).toBe(0);
  });

  it('캐릭터 대화 수: 대화 soft delete 후 줄어들고 다른 캐릭터의 대화는 세지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '첫째');
    const other = await mkCharacter(owner, '둘째');
    const a = await mkSession(owner, character);
    await mkSession(owner, character);
    await mkSession(owner, other);
    const count = async (id: CharacterId): Promise<number | undefined> => {
      const result = await characters.get(owner, id);
      return result.ok ? result.value.sessionCount : undefined;
    };
    expect(await count(character.id)).toBe(2);
    expect(await count(other.id)).toBe(1);

    await sessions.remove(owner, a.id);

    expect(await count(character.id)).toBe(1);
    expect(await count(other.id)).toBe(1);
  });

  it('삭제된 페르소나의 대화는 persona null로 보이고(AC31) 대화 자체는 그대로 보인다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersona(owner);
    const record = await mkSession(owner, character, { personaId: persona.id });
    await personas.remove(owner, persona.id);

    const fetched = await sessions.get(owner, record.id);
    const listed = await sessions.list(owner, { limit: 10 });

    expect(fetched.ok && fetched.value.persona).toBeNull();
    expect(listed.map((item) => [item.id, item.persona])).toEqual([[record.id, null]]);
  });

  it('방어: persona_id가 삭제된 페르소나를 가리키는 비정상 행도 persona null로 읽는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersona(owner);
    const record = await mkSession(owner, character, { personaId: persona.id });
    await pool().query('UPDATE personas SET deleted_at = now() WHERE id = $1', [persona.id]);

    const fetched = await sessions.get(owner, record.id);

    expect(fetched.ok && fetched.value.persona).toBeNull();
    expect((await sessions.list(owner, { limit: 10 }))[0]?.persona).toBeNull();
  });
});

describe('list: 정렬, 필터, limit, 미리보기 (AC14)', () => {
  it('last_active_at 내림차순이고 같은 시각이면 id 오름차순이다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const a = await mkSession(owner, character);
    const b = await mkSession(owner, character);
    const c = await mkSession(owner, character);
    const d = await mkSession(owner, character);
    await setLastActiveAt(a.id, '2026-01-03T00:00:00.000Z');
    await setLastActiveAt(b.id, '2026-01-01T00:00:00.000Z');
    await setLastActiveAt(c.id, '2026-01-03T00:00:00.000Z');
    await setLastActiveAt(d.id, '2026-01-02T00:00:00.000Z');

    const listed = await sessions.list(owner, { limit: 200 });

    const tied = [a.id, c.id].sort();
    expect(listed.map((item) => item.id)).toEqual([...tied, d.id, b.id]);
  });

  // 목록 쿼리의 실제 SQL을 기록한다 (drizzle logger)
  async function captureListStatement(owner: UserId): Promise<{ readonly text: string; readonly params: readonly unknown[] }> {
    const captured: { text: string; params: readonly unknown[] }[] = [];
    const recordingDb = drizzle({
      client: pool(),
      schema,
      logger: {
        logQuery: (query: string, params: unknown[]): void => {
          captured.push({ text: query, params });
        },
      },
    });
    await createSessionRepository(recordingDb).list(owner, { limit: 20 });
    const listStatement = captured.find((statement) => /from "chat_sessions"/i.test(statement.text));
    if (listStatement === undefined) {
      throw new Error('list statement was not captured');
    }
    return listStatement;
  }

  interface PlanNode {
    readonly 'Node Type': string;
    readonly 'Index Name'?: string;
    readonly Plans?: readonly PlanNode[];
  }

  function planNodes(node: PlanNode): readonly PlanNode[] {
    return [node, ...(node.Plans ?? []).flatMap((child) => planNodes(child))];
  }

  // 정렬(Sort)을 비활성화한 트랜잭션 안에서 계획만 얻는다 (EXPLAIN은 실행하지 않는다)
  async function explainWithoutSort(text: string, params: readonly unknown[]): Promise<readonly PlanNode[]> {
    const client = await pool().connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL enable_sort = off');
      const result = await client.query<{ 'QUERY PLAN': readonly { readonly Plan: PlanNode }[] }>(`EXPLAIN (FORMAT JSON) ${text}`, [...params]);
      const root = result.rows[0]?.['QUERY PLAN'][0]?.Plan;
      if (root === undefined) {
        throw new Error('EXPLAIN returned no plan');
      }
      return planNodes(root);
    } finally {
      await releaseClient(client);
    }
  }

  it('정렬 절은 desc nulls last이고, 정렬을 끈 계획이 owner 인덱스 순서를 그대로 쓴다 (평범한 Sort 노드 없음)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    for (let index = 0; index < 30; index += 1) {
      await mkSession(owner, character);
    }
    await pool().query('ANALYZE chat_sessions');
    const statement = await captureListStatement(owner);

    // SQL 텍스트: 인덱스 chat_sessions_owner_last_active_idx(last_active_at DESC NULLS LAST)와 같은 순서 표현
    expect(statement.text).toMatch(/order by "chat_sessions"\."last_active_at" desc nulls last, "chat_sessions"\."id" asc/i);

    // 계획: enable_sort=off에서 Sort가 남아 있다면 인덱스 순서를 쓰지 못한다는 뜻이다 (Incremental Sort는 인덱스 순서를 쓰므로 허용)
    const nodes = await explainWithoutSort(statement.text, statement.params);
    const nodeTypes = nodes.map((node) => node['Node Type']);
    expect(nodeTypes, nodeTypes.join(' > ')).not.toContain('Sort');
    expect(nodes.some((node) => node['Index Name'] === 'chat_sessions_owner_last_active_idx'), nodeTypes.join(' > ')).toBe(true);
  });

  it('대조군: NULLS LAST를 빼고 desc만 쓰면 같은 조건에서 평범한 Sort가 남는다 (위 계획 단언이 실제로 구분한다)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    for (let index = 0; index < 30; index += 1) {
      await mkSession(owner, character);
    }
    await pool().query('ANALYZE chat_sessions');
    const statement = await captureListStatement(owner);
    const nullsFirstText = statement.text.replace(/\bdesc nulls last\b/i, 'desc');
    expect(nullsFirstText).not.toBe(statement.text);

    const nodes = await explainWithoutSort(nullsFirstText, statement.params);

    expect(nodes.map((node) => node['Node Type'])).toContain('Sort');
  });

  it('모든 항목이 같은 시각이어도 id 오름차순으로 결정적이다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const created = await Promise.all(Array.from({ length: 6 }, () => mkSession(owner, character)));
    for (const record of created) {
      await setLastActiveAt(record.id, '2026-01-01T00:00:00.000Z');
    }

    const listed = await sessions.list(owner, { limit: 200 });

    expect(listed.map((item) => item.id)).toEqual(created.map((item) => item.id).sort());
  });

  it('characterId 필터는 그 캐릭터의 대화만 돌려주고, 삭제됐거나 없는 캐릭터 ID는 빈 목록이다 (오류 아님)', async () => {
    const owner = await newOwner();
    const first = await mkCharacter(owner, '첫째');
    const second = await mkCharacter(owner, '둘째');
    const a = await mkSession(owner, first);
    const b = await mkSession(owner, second);
    const deleted = await mkCharacter(owner, '삭제됨');
    await mkSession(owner, deleted);
    await characters.remove(owner, deleted.id);

    expect((await sessions.list(owner, { characterId: first.id, limit: 200 })).map((item) => item.id)).toEqual([a.id]);
    expect((await sessions.list(owner, { characterId: second.id, limit: 200 })).map((item) => item.id)).toEqual([b.id]);
    expect(await sessions.list(owner, { characterId: deleted.id, limit: 200 })).toEqual([]);
    expect(await sessions.list(owner, { characterId: randomCharacterId(), limit: 200 })).toEqual([]);
    expect(await sessions.list(owner, { limit: 200 })).toHaveLength(2);
  });

  it('limit은 정렬 뒤의 앞쪽 N개만 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const created = await Promise.all(Array.from({ length: 5 }, () => mkSession(owner, character)));
    for (const [index, record] of created.entries()) {
      await setLastActiveAt(record.id, `2026-01-0${String(index + 1)}T00:00:00.000Z`);
    }
    const newestFirst = [...created].reverse().map((item) => item.id);

    expect((await sessions.list(owner, { limit: 1 })).map((item) => item.id)).toEqual(newestFirst.slice(0, 1));
    expect((await sessions.list(owner, { limit: 3 })).map((item) => item.id)).toEqual(newestFirst.slice(0, 3));
    expect((await sessions.list(owner, { limit: 200 })).map((item) => item.id)).toEqual(newestFirst);
  });

  it('항목은 캐릭터/고정 버전/페르소나 참조와 날짜를 담는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { lang: 'en' });
    const persona = await mkPersona(owner, '예시 페르소나');
    const record = await mkSession(owner, character, { personaId: persona.id, modelProfileId: MISTRAL });

    const [item] = await sessions.list(owner, { limit: 10 });

    expect(item).toMatchObject({
      id: record.id,
      title: '',
      modelProfileId: 'mistral-nemo-12b',
      character: { id: character.id, name: '예시 캐릭터' },
      characterVersion: { id: character.currentVersion.id, versionNo: 1, lang: 'en' },
      persona: { id: persona.id, name: '예시 페르소나' },
    });
    expect(item?.lastActiveAt).toBeInstanceOf(Date);
    expect(item?.createdAt).toBeInstanceOf(Date);
  });

  it('미리보기는 활성 리프(첫 인사) 원문이다 ({{char}} 미치환)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '{{char}}: 안녕, {{user}}' });
    await mkSession(owner, character);

    expect((await sessions.list(owner, { limit: 10 }))[0]?.lastMessagePreview).toBe('{{char}}: 안녕, {{user}}');
  });

  it('리프의 내용이 빈 문자열이면(생성 중·실패한 빈 응답) 미리보기는 null이다 (I6, nullif)', async () => {
    const owner = await newOwner();
    const record = await mkSession(owner, await mkCharacter(owner, '예시 캐릭터', { greeting: '' }));
    const user = await insertMessage(pool(), record.id, { role: 'user', content: '질문' });
    const streaming = await insertMessage(pool(), record.id, { parentId: user, role: 'assistant', status: 'streaming', content: '' });
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, streaming]);

    expect((await sessions.list(owner, { limit: 10 }))[0]?.lastMessagePreview).toBeNull();

    // 부분 응답이 저장되면 그 내용이 미리보기다
    await pool().query("UPDATE messages SET status = 'failed', content = '부분 응답', error_code = 'timeout' WHERE id = $1", [streaming]);
    expect((await sessions.list(owner, { limit: 10 }))[0]?.lastMessagePreview).toBe('부분 응답');
  });

  it('공백뿐인 내용은 null이 아니라 그대로 미리보기다 (빈 문자열만 null로 바꾼다)', async () => {
    const owner = await newOwner();
    const record = await mkSession(owner, await mkCharacter(owner, '예시 캐릭터', { greeting: '' }));
    const leaf = await insertMessage(pool(), record.id, { role: 'user', content: '   ' });
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, leaf]);

    expect((await sessions.list(owner, { limit: 10 }))[0]?.lastMessagePreview).toBe('   ');
  });

  it('미리보기는 200자까지 자른다 (200자는 그대로, 201자부터 잘린다)', async () => {
    const owner = await newOwner();
    const exact = await mkCharacter(owner, '정확히', { greeting: 'a'.repeat(200) });
    const longer = await mkCharacter(owner, '더 긴', { greeting: `${'b'.repeat(200)}잘림` });
    const exactSession = await mkSession(owner, exact);
    const longerSession = await mkSession(owner, longer);

    const listed = await sessions.list(owner, { limit: 10 });

    expect(listed.find((item) => item.id === exactSession.id)?.lastMessagePreview).toBe('a'.repeat(200));
    expect(listed.find((item) => item.id === longerSession.id)?.lastMessagePreview).toBe('b'.repeat(200));
  });

  it('한글 300자와 이모지 250개도 문자(코드 포인트) 200개로 자르고 서로게이트를 쪼개지 않는다', async () => {
    const owner = await newOwner();
    const korean = await mkCharacter(owner, '한글', { greeting: '가'.repeat(300) });
    const emoji = await mkCharacter(owner, '이모지', { greeting: '😀'.repeat(250) });
    const koreanSession = await mkSession(owner, korean);
    const emojiSession = await mkSession(owner, emoji);

    const listed = await sessions.list(owner, { limit: 10 });

    const koreanPreview = listed.find((item) => item.id === koreanSession.id)?.lastMessagePreview ?? '';
    const emojiPreview = listed.find((item) => item.id === emojiSession.id)?.lastMessagePreview ?? '';
    expect(Array.from(koreanPreview)).toHaveLength(200);
    expect(Array.from(emojiPreview)).toHaveLength(200);
    expect(emojiPreview).toBe('😀'.repeat(200));
    expect(emojiPreview.isWellFormed()).toBe(true);
  });

  it('메시지가 없으면 null이다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '' });
    await mkSession(owner, character);

    expect((await sessions.list(owner, { limit: 10 }))[0]?.lastMessagePreview).toBeNull();
  });

  it('활성 리프를 따라간다: 리프가 다른 메시지로 바뀌면 그 내용이 미리보기다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '첫 인사' });
    const record = await mkSession(owner, character);
    const root = (await messageRows(record.id))[0]?.id ?? '';
    const reply = await insertMessage(pool(), record.id, { parentId: root, role: 'user', content: '마지막 사용자 메시지' });
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, reply]);

    expect((await sessions.list(owner, { limit: 10 }))[0]?.lastMessagePreview).toBe('마지막 사용자 메시지');
  });

  it('활성 리프가 다른 세션의 메시지를 가리키면 미리보기는 null이다 (세션 일치 확인)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '다른 세션의 첫 인사' });
    const victim = await mkSession(owner, character, { greetingIndex: 0 });
    const emptyCharacter = await mkCharacter(owner, '빈 캐릭터', { greeting: '' });
    const target = await mkSession(owner, emptyCharacter);
    const foreignMessage = (await messageRows(victim.id))[0]?.id ?? '';
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [target.id, foreignMessage]);

    const listed = await sessions.list(owner, { limit: 10 });

    expect(listed.find((item) => item.id === target.id)?.lastMessagePreview).toBeNull();
    expect(listed.find((item) => item.id === victim.id)?.lastMessagePreview).toBe('다른 세션의 첫 인사');
  });

  it('여러 대화 중 하나가 미리보기가 없어도 다른 대화의 미리보기는 각자의 것이다', async () => {
    const owner = await newOwner();
    const withGreeting = await mkCharacter(owner, 'A', { greeting: 'A의 인사' });
    const withoutGreeting = await mkCharacter(owner, 'B', { greeting: '' });
    const a = await mkSession(owner, withGreeting);
    const b = await mkSession(owner, withoutGreeting);

    const listed = await sessions.list(owner, { limit: 10 });

    expect(listed.find((item) => item.id === a.id)?.lastMessagePreview).toBe('A의 인사');
    expect(listed.find((item) => item.id === b.id)?.lastMessagePreview).toBeNull();
  });
});

describe('get / update (AC15, AC16)', () => {
  it('get은 greetingIndex를 포함한 레코드를 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const record = await mkSession(owner, character, { greetingIndex: 2 });

    const fetched = await sessions.get(owner, record.id);

    expect(fetched.ok && fetched.value).toEqual(record);
    expect(fetched.ok && fetched.value.greetingIndex).toBe(2);
  });

  it('title과 modelProfileId를 바꾸고 다른 필드는 그대로이며 last_active_at은 바뀌지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersona(owner);
    const record = await mkSession(owner, character, { personaId: persona.id, greetingIndex: 1 });
    await setLastActiveAt(record.id, OLD_TIMESTAMP);
    const before = await sessionRow(record.id);

    const updated = await sessions.update(owner, record.id, { title: '새 제목', modelProfileId: MISTRAL });

    expect(updated.ok).toBe(true);
    expect(updated.ok && updated.value).toMatchObject({ id: record.id, title: '새 제목', modelProfileId: 'mistral-nemo-12b', greetingIndex: 1 });
    expect(updated.ok && updated.value.persona).toEqual({ id: persona.id, name: '예시 페르소나' });
    expect(updated.ok && updated.value.lastActiveAt.toISOString()).toBe(OLD_TIMESTAMP);
    const after = await sessionRow(record.id);
    expect(after.last_active_at.toISOString()).toBe(OLD_TIMESTAMP);
    expect(after).toEqual({ ...before, title: '새 제목', model_profile_id: 'mistral-nemo-12b' });
  });

  it('title만 바꾸면 모델은 그대로이고, 모델만 바꾸면 제목은 그대로다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const record = await mkSession(owner, character);

    await sessions.update(owner, record.id, { title: '제목만' });
    expect(await sessionRow(record.id)).toMatchObject({ title: '제목만', model_profile_id: 'qwen3-8b' });

    await sessions.update(owner, record.id, { modelProfileId: MISTRAL });
    expect(await sessionRow(record.id)).toMatchObject({ title: '제목만', model_profile_id: 'mistral-nemo-12b' });
  });

  it('빈 제목("")으로 되돌릴 수 있다 (기본 제목)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const record = await mkSession(owner, character);
    await sessions.update(owner, record.id, { title: '임시 제목' });

    const cleared = await sessions.update(owner, record.id, { title: '' });

    expect(cleared.ok && cleared.value.title).toBe('');
    expect((await sessionRow(record.id)).title).toBe('');
  });

  it('undefined 필드는 바꾸지 않는다 ({ title: undefined, modelProfileId })', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const record = await mkSession(owner, character);
    await sessions.update(owner, record.id, { title: '유지될 제목' });

    await sessions.update(owner, record.id, { title: undefined, modelProfileId: MISTRAL });

    expect(await sessionRow(record.id)).toMatchObject({ title: '유지될 제목', model_profile_id: 'mistral-nemo-12b' });
  });

  it('바꿀 값이 전혀 없으면 보이는 대화는 그대로 돌려주고, 보이지 않는 대화는 not_found다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const record = await mkSession(owner, character);
    const gone = await mkSession(owner, character);
    await sessions.remove(owner, gone.id);

    expect(await sessions.update(owner, record.id, {})).toEqual({ ok: true, value: record });
    expect(await sessions.update(owner, gone.id, {})).toEqual({ ok: false, error: { kind: 'not_found' } });
  });

  // UPDATE 문장이 끝난 직후(같은 트랜잭션의 재조회 전)에 다른 연결에서 캐릭터 soft delete를 커밋한다.
  // 전용 풀의 클라이언트 query를 감싸 결정적으로 두 문장 사이에 끼워 넣는다.
  it('UPDATE와 재조회 사이에 캐릭터 soft delete가 커밋되면 던지지 않고 not_found를 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const record = await mkSession(owner, character);
    const interceptingClient = createDbClient(database.postgres.url, { max: 1, applicationName: 'lcc-db-test-intercept' });
    let interceptions = 0;
    interceptingClient.pool.on('connect', (client) => {
      const original: unknown = Reflect.get(client, 'query');
      if (typeof original !== 'function') {
        throw new Error('pg client query is not a function');
      }
      Object.defineProperty(client, 'query', {
        configurable: true,
        value: async (...args: unknown[]): Promise<unknown> => {
          const result: unknown = await Reflect.apply(original, client, args);
          const first = args[0];
          const text = typeof first === 'string' ? first : typeof first === 'object' && first !== null && 'text' in first ? first.text : undefined;
          if (typeof text === 'string' && /^update "chat_sessions"/i.test(text.trimStart())) {
            interceptions += 1;
            // 다른 연결(공용 풀)에서 자동 커밋으로 캐릭터를 삭제한다. 세션 UPDATE는 캐릭터 행을 잠그지 않으므로 기다리지 않는다.
            await pool().query('UPDATE characters SET deleted_at = now(), updated_at = now() WHERE id = $1', [character.id]);
          }
          return result;
        },
      });
    });
    try {
      const result = await createSessionRepository(interceptingClient.db).update(owner, record.id, { title: '삭제 경합 제목' });

      expect(interceptions).toBe(1);
      expect(result).toEqual({ ok: false, error: { kind: 'not_found' } });
    } finally {
      await interceptingClient.close();
    }
    // 이후 어떤 경로로도 보이지 않는다
    expect(await sessions.get(owner, record.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.list(owner, { limit: 10 })).toEqual([]);
  });
});

describe('remove (AC17)', () => {
  it('soft delete한다: deleted_at이 설정되고 메시지 행은 그대로이며 목록/조회에서 사라진다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const record = await mkSession(owner, character);
    await sessions.update(owner, record.id, { title: '삭제될 대화' });
    const messagesBefore = await messageRows(record.id);
    expect(messagesBefore).toHaveLength(1);

    const removed = await sessions.remove(owner, record.id);

    expect(removed).toEqual({ ok: true, value: undefined });
    expect((await sessionRow(record.id)).deleted_at).toBeInstanceOf(Date);
    expect(await messageRows(record.id)).toEqual(messagesBefore);
    expect(await countRows(pool(), 'chat_sessions')).toBe(1);
    expect(await sessions.list(owner, { limit: 10 })).toEqual([]);
    expect(await sessions.get(owner, record.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
  });

  it('두 번째 삭제는 not_found이고 deleted_at을 다시 쓰지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const record = await mkSession(owner, character);
    await sessions.remove(owner, record.id);
    const firstDeletedAt = (await sessionRow(record.id)).deleted_at;

    const second = await sessions.remove(owner, record.id);

    expect(second).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect((await sessionRow(record.id)).deleted_at).toEqual(firstDeletedAt);
  });

  it('다른 대화에는 영향이 없다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const gone = await mkSession(owner, character);
    const kept = await mkSession(owner, character);

    await sessions.remove(owner, gone.id);

    expect((await sessions.list(owner, { limit: 10 })).map((item) => item.id)).toEqual([kept.id]);
    expect((await sessionRow(kept.id)).deleted_at).toBeNull();
  });
});

describe('listActivePath (AC21)', () => {
  it('첫 인사만 있으면 그 메시지 하나를 필드와 함께 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '{{char}} 인사' });
    const record = await mkSession(owner, character);

    const path = await listPath(owner, record.id);

    expect(path.ok).toBe(true);
    if (!path.ok) {
      return;
    }
    expect(path.value).toHaveLength(1);
    expect(path.value[0]).toMatchObject({
      parentId: null,
      role: 'assistant',
      content: '{{char}} 인사',
      status: 'complete',
      modelProfileId: null,
      editedAt: null,
    });
    expect(path.value[0]?.createdAt).toBeInstanceOf(Date);
    expect(path.value[0]?.id).toBe((await messageRows(record.id))[0]?.id);
  });

  it('active_leaf_id가 없으면 빈 배열이다 (빈 첫 인사)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '' });
    const record = await mkSession(owner, character);

    expect(await listPath(owner, record.id)).toEqual({ ok: true, value: [] });
  });

  it('여러 단계 경로를 루트부터 리프까지 순서대로 돌려주고 형제 가지는 제외한다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '루트 인사' });
    const record = await mkSession(owner, character);
    const root = (await messageRows(record.id))[0]?.id ?? '';
    const user1 = await insertMessage(pool(), record.id, { parentId: root, role: 'user', content: '사용자 1' });
    const assistant1 = await insertMessage(pool(), record.id, { parentId: user1, role: 'assistant', content: '응답 1' });
    const assistant1Sibling = await insertMessage(pool(), record.id, { parentId: user1, role: 'assistant', content: '응답 1 (다른 가지)' });
    const user2 = await insertMessage(pool(), record.id, { parentId: assistant1, role: 'user', content: '사용자 2' });
    await insertMessage(pool(), record.id, { parentId: assistant1Sibling, role: 'user', content: '다른 가지의 자식' });
    // 경로 순서는 created_at이 아니라 부모 관계로 정해진다: 루트의 created_at을 가장 늦게 바꾼다
    await pool().query("UPDATE messages SET created_at = '2030-01-01T00:00:00Z' WHERE id = $1", [root]);
    await pool().query("UPDATE messages SET model_profile_id = 'qwen3-8b', edited_at = '2026-02-03T04:05:06Z' WHERE id = $1", [assistant1]);
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, user2]);

    const path = await listPath(owner, record.id);

    expect(path.ok && path.value.map((message) => message.content)).toEqual(['루트 인사', '사용자 1', '응답 1', '사용자 2']);
    expect(path.ok && path.value.map((message) => message.id)).toEqual([root, user1, assistant1, user2]);
    expect(path.ok && path.value.map((message) => message.parentId)).toEqual([null, root, user1, assistant1]);
    expect(path.ok && path.value.map((message) => message.role)).toEqual(['assistant', 'user', 'assistant', 'user']);
    const withModel = path.ok ? path.value[2] : undefined;
    expect(withModel?.modelProfileId).toBe('qwen3-8b');
    expect(withModel?.editedAt?.toISOString()).toBe('2026-02-03T04:05:06.000Z');
  });

  it('리프가 형제 가지로 바뀌면 그 가지의 경로를 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '루트 인사' });
    const record = await mkSession(owner, character);
    const root = (await messageRows(record.id))[0]?.id ?? '';
    const user1 = await insertMessage(pool(), record.id, { parentId: root, role: 'user', content: '사용자 1' });
    await insertMessage(pool(), record.id, { parentId: user1, role: 'assistant', content: '응답 A' });
    const other = await insertMessage(pool(), record.id, { parentId: user1, role: 'assistant', content: '응답 B' });
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, other]);

    const path = await listPath(owner, record.id);

    expect(path.ok && path.value.map((message) => message.content)).toEqual(['루트 인사', '사용자 1', '응답 B']);
  });

  it('깊은 사슬(60단계)도 루트부터 순서대로 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '메시지 0' });
    const record = await mkSession(owner, character);
    let parent = (await messageRows(record.id))[0]?.id ?? '';
    for (let index = 1; index < 60; index += 1) {
      parent = await insertMessage(pool(), record.id, { parentId: parent, role: index % 2 === 0 ? 'assistant' : 'user', content: `메시지 ${String(index)}` });
    }
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, parent]);

    const path = await listPath(owner, record.id);

    expect(path.ok && path.value.map((message) => message.content)).toEqual(Array.from({ length: 60 }, (_unused, index) => `메시지 ${String(index)}`));
  });

  it('리프가 다른 세션의 메시지이면 빈 경로다 (세션 일치 확인)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '다른 세션 인사' });
    const other = await mkSession(owner, character);
    const emptyCharacter = await mkCharacter(owner, '빈 캐릭터', { greeting: '' });
    const target = await mkSession(owner, emptyCharacter);
    const foreign = (await messageRows(other.id))[0]?.id ?? '';
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [target.id, foreign]);

    expect(await listPath(owner, target.id)).toEqual({ ok: true, value: [] });
  });

  it('손상된 데이터의 부모 순환도 무한 반복하지 않고 각 메시지를 한 번씩만 돌려준다 (깊이 상한 + 첫 방문 선택)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '루트' });
    const record = await mkSession(owner, character);
    const root = (await messageRows(record.id))[0]?.id ?? '';
    const middle = await insertMessage(pool(), record.id, { parentId: root, role: 'user', content: '가운데' });
    const leaf = await insertMessage(pool(), record.id, { parentId: middle, role: 'assistant', content: '리프' });
    await pool().query('UPDATE messages SET parent_id = $2 WHERE id = $1', [root, leaf]);
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, leaf]);

    const path = await listPath(owner, record.id);

    expect(path.ok && path.value.map((message) => message.id).sort()).toEqual([root, middle, leaf].sort());
    expect(path.ok && path.value).toHaveLength(3);
  });

  it('순환이 꼬리(rho 모양)와 무관한 형제 가지를 함께 가진 손상 데이터도 활성 경로의 메시지를 한 번씩만 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '' });
    const record = await mkSession(owner, character);
    // 꼬리: leaf -> tail2 -> tail1 -> cycle1 -> cycle3 -> cycle2 -> cycle1 (순환)
    const cycle1 = await insertMessage(pool(), record.id, { parentId: null, role: 'assistant', content: '순환 1' });
    const cycle2 = await insertMessage(pool(), record.id, { parentId: cycle1, role: 'user', content: '순환 2' });
    const cycle3 = await insertMessage(pool(), record.id, { parentId: cycle2, role: 'assistant', content: '순환 3' });
    await pool().query('UPDATE messages SET parent_id = $2 WHERE id = $1', [cycle1, cycle3]);
    const tail1 = await insertMessage(pool(), record.id, { parentId: cycle1, role: 'user', content: '꼬리 1' });
    const tail2 = await insertMessage(pool(), record.id, { parentId: tail1, role: 'assistant', content: '꼬리 2' });
    const leaf = await insertMessage(pool(), record.id, { parentId: tail2, role: 'user', content: '리프' });
    // 활성 경로 밖의 형제 가지 (돌려주면 안 된다)
    const sibling = await insertMessage(pool(), record.id, { parentId: tail1, role: 'assistant', content: '형제 가지' });
    await insertMessage(pool(), record.id, { parentId: sibling, role: 'user', content: '형제 가지의 자식' });
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, leaf]);

    const path = await listPath(owner, record.id);
    const source = await sessions.getChatContextSource(owner, record.id);

    const expected = [cycle1, cycle2, cycle3, tail1, tail2, leaf].sort();
    expect(path.ok && path.value.map((message) => message.id).sort()).toEqual(expected);
    expect(path.ok && path.value).toHaveLength(6);
    // 전체 순서: 메시지마다 처음 방문한 깊이(leaf 0, tail2 1, tail1 2, cycle1 3, cycle3 4, cycle2 5)의 내림차순
    expect(path.ok && path.value.map((message) => message.id)).toEqual([cycle2, cycle3, cycle1, tail1, tail2, leaf]);
    // 리프는 가장 얕은 깊이(0)라 항상 마지막이다
    expect(path.ok && path.value.at(-1)?.id).toBe(leaf);
    expect(path.ok && path.value.map((message) => message.content)).not.toContain('형제 가지');
    expect(source.ok && source.value.activePath.map((message) => message.id)).toEqual(path.ok ? path.value.map((message) => message.id) : []);
  });

  describe('긴 선형 활성 사슬 (DB-1: 이차 시간/메모리 회귀 방지)', () => {
    const CHAIN_LENGTH = 10_000;
    // 개선 전 구현(CYCLE 절)은 같은 데이터에서 약 5~10초가 걸렸다. 느린 CI를 감안해 넉넉히 잡는다
    const TIME_BOUND_MS = 3000;

    // 부모 링크가 올바른 선형 사슬을 한 문장(INSERT ... SELECT)으로 넣고 active_leaf_id를 마지막 메시지로 옮긴다.
    // 같은 문장 안의 자기 참조 FK는 문장 끝에서 검사되므로 한 번에 넣을 수 있다
    async function buildLinearChain(sessionId: string, length: number): Promise<{ readonly rootId: string; readonly leafId: string }> {
      await pool().query(
        `INSERT INTO messages (id, session_id, parent_id, role, status, content, created_at)
         SELECT linked.id, $1::uuid, linked.parent_id,
                CASE WHEN linked.n % 2 = 1 THEN 'user' ELSE 'assistant' END,
                'complete',
                'message ' || linked.n::text || ' ' || repeat('가', 200),
                timestamptz '2026-01-01T00:00:00Z' + linked.n * interval '1 millisecond'
         FROM (
           SELECT n, id, lag(id) OVER (ORDER BY n) AS parent_id
           FROM (SELECT n, gen_random_uuid() AS id FROM generate_series(1, $2::int) AS n) AS chain
         ) AS linked`,
        [sessionId, length],
      );
      const ends = await pool().query<{ root_id: string; leaf_id: string }>(
        `SELECT (SELECT id FROM messages WHERE session_id = $1 AND parent_id IS NULL) AS root_id,
                (SELECT id FROM messages WHERE session_id = $1 AND content LIKE $2) AS leaf_id`,
        [sessionId, `message ${String(length)} %`],
      );
      const row = ends.rows[0];
      if (row === undefined) {
        throw new Error('chain ends missing');
      }
      await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [sessionId, row.leaf_id]);
      return { rootId: row.root_id, leafId: row.leaf_id };
    }

    function expectedPrefixes(length: number): readonly string[] {
      return Array.from({ length }, (_unused, index) => `message ${String(index + 1)} `);
    }

    async function chainFixture(): Promise<{ readonly owner: UserId; readonly record: SessionRecord; readonly rootId: string; readonly leafId: string }> {
      const owner = await newOwner();
      const record = await mkSession(owner, await mkCharacter(owner, '예시 캐릭터', { greeting: '' }));
      const ends = await buildLinearChain(record.id, CHAIN_LENGTH);
      return { owner, record, ...ends };
    }

    it('10,000개 메시지의 사슬: 최신 페이지(limit 200)는 제한 시간 안에 리프 쪽 200개를 순서대로 돌려준다 (AC18)', async () => {
      const { owner, record, leafId } = await chainFixture();

      const startedAt = performance.now();
      const page = await sessions.listActivePath(owner, record.id, { limit: 200 });
      const elapsedMs = performance.now() - startedAt;

      expect(page.ok).toBe(true);
      const items = page.ok ? page.value.items : [];
      expect(items).toHaveLength(200);
      expect(items.at(-1)?.id).toBe(leafId);
      expect(items.every((message, index) => index === 0 || message.parentId === items[index - 1]?.id)).toBe(true);
      expect(items.map((message) => message.content.slice(0, message.content.indexOf(' ', 8) + 1))).toEqual(
        expectedPrefixes(CHAIN_LENGTH).slice(CHAIN_LENGTH - 200),
      );
      expect(page.ok && page.value.nextBefore).toBe(items[0]?.id);
      expect(elapsedMs).toBeLessThan(TIME_BOUND_MS);
    });

    it('10,000개 메시지의 사슬: 가장 깊은 before(루트 바로 다음 메시지)도 제한 시간 안에 처리한다 (AC18)', async () => {
      const { owner, record, rootId } = await chainFixture();
      const second = await pool().query<{ id: string }>('SELECT id FROM messages WHERE session_id = $1 AND parent_id = $2', [record.id, rootId]);
      const before = MessageIdSchema.parse(second.rows[0]?.id);

      const startedAt = performance.now();
      const page = await sessions.listActivePath(owner, record.id, { before, limit: 200 });
      const elapsedMs = performance.now() - startedAt;

      expect(page).toEqual({ ok: true, value: { items: [expect.objectContaining({ id: rootId, parentId: null })], nextBefore: null } });
      expect(elapsedMs).toBeLessThan(TIME_BOUND_MS);
    });

    it('10,000개 메시지의 사슬: before 커서를 따라 200개씩 50페이지로 빠짐·중복 없이 전체를 복원하고 페이지마다 제한 시간 안이다 (AC18)', async () => {
      const { owner, record, rootId, leafId } = await chainFixture();
      const collected: SessionMessageRecord[][] = [];
      let before: MessageId | undefined;
      let slowestMs = 0;

      for (let pages = 0; pages < 60; pages += 1) {
        const startedAt = performance.now();
        const page = await sessions.listActivePath(owner, record.id, { ...(before === undefined ? {} : { before }), limit: 200 });
        slowestMs = Math.max(slowestMs, performance.now() - startedAt);
        if (!page.ok) {
          throw new Error(`page ${String(pages)} failed: ${page.error.kind}`);
        }
        collected.unshift([...page.value.items]);
        if (page.value.nextBefore === null) {
          break;
        }
        before = page.value.nextBefore;
      }

      const all = collected.flat();
      expect(collected).toHaveLength(CHAIN_LENGTH / 200);
      expect(all).toHaveLength(CHAIN_LENGTH);
      expect(all[0]?.id).toBe(rootId);
      expect(all.at(-1)?.id).toBe(leafId);
      expect(new Set(all.map((message) => message.id)).size).toBe(CHAIN_LENGTH);
      expect(all.every((message, index) => index === 0 || message.parentId === all[index - 1]?.id)).toBe(true);
      expect(all.map((message) => message.content.slice(0, message.content.indexOf(' ', 8) + 1))).toEqual(expectedPrefixes(CHAIN_LENGTH));
      expect(slowestMs).toBeLessThan(TIME_BOUND_MS);
    });

    it('10,000개 메시지의 사슬을 getChatContextSource가 같은 경로로, 제한 시간 안에 돌려준다', async () => {
      const { owner, record, rootId, leafId } = await chainFixture();

      const startedAt = performance.now();
      const result = await sessions.getChatContextSource(owner, record.id);
      const elapsedMs = performance.now() - startedAt;

      expect(result.ok).toBe(true);
      const messages = result.ok ? result.value.activePath : [];
      expect(messages).toHaveLength(CHAIN_LENGTH);
      expect(messages[0]?.id).toBe(rootId);
      expect(messages.at(-1)?.id).toBe(leafId);
      expect(messages.map((message) => message.content.slice(0, message.content.indexOf(' ', 8) + 1))).toEqual(expectedPrefixes(CHAIN_LENGTH));
      expect(elapsedMs).toBeLessThan(TIME_BOUND_MS);
      // listActivePath(최신 200개)는 이 경로의 끝부분과 같다
      const listed = await listPath(owner, record.id);
      expect(listed.ok && listed.value.map((message) => message.id)).toEqual(messages.slice(-200).map((message) => message.id));
    });
  });

  it('없는/삭제된/다른 소유자/삭제된 캐릭터의 대화는 not_found다 (메시지 행이 남아 있어도)', async () => {
    const owner = await newOwner();
    const other = await newOwner('example-other');
    const character = await mkCharacter(owner);
    const removed = await mkSession(owner, character);
    const foreign = await mkSession(owner, character);
    await sessions.remove(owner, removed.id);

    expect(await listPath(owner, removed.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await listPath(other, foreign.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await listPath(owner, randomSessionId())).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await messageRows(removed.id)).toHaveLength(1);
  });
});

describe('listActivePath 페이지 (M1 I6, AC18)', () => {
  // greeting이 없는 세션에 길이 count의 선형 사슬(m1 ... mN)을 만들고 마지막 메시지를 활성 리프로 둔다
  async function chainSession(count: number): Promise<{ readonly owner: UserId; readonly sessionId: SessionId; readonly ids: readonly MessageId[] }> {
    const owner = await newOwner();
    const record = await mkSession(owner, await mkCharacter(owner, '예시 캐릭터', { greeting: '' }));
    const ids: MessageId[] = [];
    let parent: string | null = null;
    for (let index = 1; index <= count; index += 1) {
      const id = await insertMessage(pool(), record.id, { parentId: parent, role: index % 2 === 1 ? 'user' : 'assistant', content: `m${String(index)}` });
      ids.push(MessageIdSchema.parse(id));
      parent = id;
    }
    if (parent !== null) {
      await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, parent]);
    }
    return { owner, sessionId: record.id, ids };
  }

  function contents(page: Awaited<ReturnType<SessionRepository['listActivePath']>>): readonly string[] {
    return page.ok ? page.value.items.map((message) => message.content) : [];
  }

  it('최신 limit개를 루트→리프 순서로 돌려주고 nextBefore는 페이지 첫 메시지의 ID다', async () => {
    const { owner, sessionId, ids } = await chainSession(12);

    const page = await sessions.listActivePath(owner, sessionId, { limit: 5 });

    expect(contents(page)).toEqual(['m8', 'm9', 'm10', 'm11', 'm12']);
    expect(page.ok && page.value.nextBefore).toBe(ids[7]);
  });

  it('before 커서를 따라가면 빠짐·중복 없이 전체 경로를 복원하고 마지막 페이지의 nextBefore는 null이다', async () => {
    const { owner, sessionId, ids } = await chainSession(12);
    const pages: (readonly string[])[] = [];
    let before: MessageId | undefined;

    for (let guard = 0; guard < 10; guard += 1) {
      const page = await sessions.listActivePath(owner, sessionId, { ...(before === undefined ? {} : { before }), limit: 5 });
      pages.unshift(contents(page));
      if (!page.ok || page.value.nextBefore === null) {
        expect(page.ok && page.value.nextBefore).toBeNull();
        break;
      }
      before = page.value.nextBefore;
    }

    expect(pages.map((page) => page.length)).toEqual([2, 5, 5]);
    expect(pages.flat()).toEqual(ids.map((_id, index) => `m${String(index + 1)}`));
  });

  it('경로 길이가 limit과 같으면 nextBefore는 null이고, limit+1이면 다음 페이지에 1개가 남는다 (경계)', async () => {
    const exact = await chainSession(5);
    const over = await chainSession(6);

    const exactPage = await sessions.listActivePath(exact.owner, exact.sessionId, { limit: 5 });
    const overPage = await sessions.listActivePath(over.owner, over.sessionId, { limit: 5 });

    expect(contents(exactPage)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    expect(exactPage.ok && exactPage.value.nextBefore).toBeNull();
    expect(contents(overPage)).toEqual(['m2', 'm3', 'm4', 'm5', 'm6']);
    expect(overPage.ok && overPage.value.nextBefore).toBe(over.ids[1]);
    const rest = await sessions.listActivePath(over.owner, over.sessionId, { before: at(over.ids, 1), limit: 5 });
    expect(contents(rest)).toEqual(['m1']);
    expect(rest.ok && rest.value.nextBefore).toBeNull();
  });

  it('limit 1도 한 개씩 돌려준다', async () => {
    const { owner, sessionId, ids } = await chainSession(3);

    const page = await sessions.listActivePath(owner, sessionId, { limit: 1 });

    expect(contents(page)).toEqual(['m3']);
    expect(page.ok && page.value.nextBefore).toBe(ids[2]);
  });

  it('before가 루트이면 빈 페이지이고 nextBefore도 null이다', async () => {
    const { owner, sessionId, ids } = await chainSession(3);

    const page = await sessions.listActivePath(owner, sessionId, { before: at(ids, 0), limit: 5 });

    expect(page).toEqual({ ok: true, value: { items: [], nextBefore: null } });
  });

  it('before가 리프 자신이어도 활성 경로 위이므로 그 앞의 메시지를 돌려준다', async () => {
    const { owner, sessionId } = await chainSession(3);
    const leaf = (await sessions.listActivePath(owner, sessionId, { limit: 1 }));
    const leafId = leaf.ok ? leaf.value.items[0]?.id : undefined;

    const page = await sessions.listActivePath(owner, sessionId, { before: MessageIdSchema.parse(leafId), limit: 5 });

    expect(contents(page)).toEqual(['m1', 'm2']);
  });

  it('활성 경로 밖(형제 가지, 다른 세션, 없는 ID)의 before는 before_not_on_path다', async () => {
    const { owner, sessionId, ids } = await chainSession(4);
    // m2의 다른 자식(형제 가지)과 그 자식
    const branch = await insertMessage(pool(), sessionId, { parentId: at(ids, 1), role: 'user', content: '다른 가지' });
    const branchChild = await insertMessage(pool(), sessionId, { parentId: branch, role: 'assistant', content: '다른 가지의 자식' });
    const foreign = await chainSession(2);
    const notOnPath = { ok: false, error: { kind: 'before_not_on_path' } };

    for (const before of [branch, branchChild, at(foreign.ids, 0), randomUUID()]) {
      expect(await sessions.listActivePath(owner, sessionId, { before: MessageIdSchema.parse(before), limit: 5 }), before).toEqual(notOnPath);
    }
  });

  it('활성 리프가 없으면 빈 페이지이고, before를 주면 before_not_on_path다', async () => {
    const owner = await newOwner();
    const record = await mkSession(owner, await mkCharacter(owner, '예시 캐릭터', { greeting: '' }));
    const orphan = await insertMessage(pool(), record.id);

    expect(await sessions.listActivePath(owner, record.id, { limit: 5 })).toEqual({ ok: true, value: { items: [], nextBefore: null } });
    expect(await sessions.listActivePath(owner, record.id, { before: MessageIdSchema.parse(orphan), limit: 5 })).toEqual({
      ok: false,
      error: { kind: 'before_not_on_path' },
    });
  });

  it('손상된 순환 데이터에서도 before 위치 확인이 끝나고(무한 반복 없음) 경로 밖 before는 거부한다', async () => {
    const owner = await newOwner();
    const record = await mkSession(owner, await mkCharacter(owner, '예시 캐릭터', { greeting: '' }));
    const a = await insertMessage(pool(), record.id, { parentId: null, role: 'user', content: 'a' });
    const b = await insertMessage(pool(), record.id, { parentId: a, role: 'assistant', content: 'b' });
    const c = await insertMessage(pool(), record.id, { parentId: b, role: 'user', content: 'c' });
    await pool().query('UPDATE messages SET parent_id = $2 WHERE id = $1', [a, c]);
    const stray = await insertMessage(pool(), record.id, { parentId: null, role: 'user', content: '경로 밖' });
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, c]);

    const rejected = await sessions.listActivePath(owner, record.id, { before: MessageIdSchema.parse(stray), limit: 5 });
    const accepted = await sessions.listActivePath(owner, record.id, { before: MessageIdSchema.parse(a), limit: 5 });

    expect(rejected).toEqual({ ok: false, error: { kind: 'before_not_on_path' } });
    expect(accepted.ok).toBe(true);
    // 순환이어도 각 메시지는 한 번씩만 나온다
    expect(new Set(contents(accepted)).size).toBe(contents(accepted).length);
  });

  it('없는/삭제된/다른 소유자의 대화는 before와 무관하게 not_found다', async () => {
    const { owner, sessionId, ids } = await chainSession(2);
    const other = await newOwner('example-other');
    const gone = await chainSession(2);
    await sessions.remove(gone.owner, gone.sessionId);
    const notFound = { ok: false, error: { kind: 'not_found' } };

    expect(await sessions.listActivePath(other, sessionId, { limit: 5 })).toEqual(notFound);
    expect(await sessions.listActivePath(other, sessionId, { before: at(ids, 1), limit: 5 })).toEqual(notFound);
    expect(await sessions.listActivePath(gone.owner, gone.sessionId, { limit: 5 })).toEqual(notFound);
    expect(await sessions.listActivePath(owner, randomSessionId(), { limit: 5 })).toEqual(notFound);
  });

  it('메시지 레코드에 finishReason/errorCode가 실린다 (완료/실패/생성 중)', async () => {
    const owner = await newOwner();
    const record = await mkSession(owner, await mkCharacter(owner, '예시 캐릭터', { greeting: '' }));
    const user = await insertMessage(pool(), record.id, { role: 'user', content: '질문' });
    const done = await insertMessage(pool(), record.id, { parentId: user, role: 'assistant', content: '응답' });
    await pool().query("UPDATE messages SET finish_reason = 'length' WHERE id = $1", [done]);
    const failed = await insertMessage(pool(), record.id, { parentId: done, role: 'assistant', status: 'failed', content: '부분' });
    await pool().query("UPDATE messages SET error_code = 'timeout' WHERE id = $1", [failed]);
    const streaming = await insertMessage(pool(), record.id, { parentId: failed, role: 'assistant', status: 'streaming' });
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, streaming]);

    const page = await sessions.listActivePath(owner, record.id, { limit: 10 });

    expect(page.ok && page.value.items.map((message) => [message.status, message.finishReason, message.errorCode])).toEqual([
      ['complete', null, null],
      ['complete', 'length', null],
      ['failed', null, 'timeout'],
      ['streaming', null, null],
    ]);
  });

  describe('SQL (워크로드 한도)', () => {
    function recordingSessions(statements: string[]): SessionRepository {
      return createSessionRepository(
        drizzle({
          client: pool(),
          schema,
          logger: {
            logQuery: (query: string): void => {
              statements.push(query);
            },
          },
        }),
      );
    }

    it('before 없이 읽으면 count(*) 없이 limit 깊이까지만 올라가는 한 번의 재귀 쿼리다', async () => {
      const { owner, sessionId } = await chainSession(8);
      const statements: string[] = [];

      await recordingSessions(statements).listActivePath(owner, sessionId, { limit: 3 });

      const recursive = statements.filter((statement) => /with recursive/i.test(statement));
      expect(recursive).toHaveLength(1);
      expect(recursive[0]).not.toMatch(/count\(\*\)/i);
      expect(recursive[0]).toMatch(/depth\s*<\s*\$/i);
    });

    it('before가 있으면 위치 확인용 좁은 재귀 쿼리(count(*) 순환 보호)가 추가된다', async () => {
      const { owner, sessionId, ids } = await chainSession(8);
      const statements: string[] = [];

      await recordingSessions(statements).listActivePath(owner, sessionId, { before: at(ids, 5), limit: 3 });

      const recursive = statements.filter((statement) => /with recursive/i.test(statement));
      expect(recursive).toHaveLength(2);
      expect(recursive.filter((statement) => /count\(\*\)/i.test(statement))).toHaveLength(1);
    });

    it('읽기 전용 REPEATABLE READ 트랜잭션 안에서 실행된다', async () => {
      const { owner, sessionId } = await chainSession(3);
      const statements: string[] = [];

      await recordingSessions(statements).listActivePath(owner, sessionId, { limit: 3 });

      const begin = statements.find((statement) => /^begin/i.test(statement));
      expect(begin).toMatch(/repeatable read/i);
      expect(begin).toMatch(/read only/i);
    });
  });
});

describe('getChatContextSource (M1 I5)', () => {
  // 읽기 전용 경로가 실제로 내보내는 SQL을 기록한다 (drizzle logger)
  function recordingSessions(statements: string[]): SessionRepository {
    const recordingDb = drizzle({
      client: pool(),
      schema,
      logger: {
        logQuery: (query: string): void => {
          statements.push(query);
        },
      },
    });
    return createSessionRepository(recordingDb);
  }

  const NOT_FOUND = { ok: false, error: { kind: 'not_found' } } as const;

  async function mkPersonaWith(owner: UserId, name: string, description: string): Promise<PersonaRecord> {
    const result = await personas.create(owner, { name, description, isDefault: false });
    if (!result.ok) {
      throw new Error(`persona create failed: ${result.error.kind}`);
    }
    return result.value;
  }

  async function source(owner: UserId, id: SessionId): Promise<Awaited<ReturnType<SessionRepository['getChatContextSource']>>> {
    return sessions.getChatContextSource(owner, id);
  }

  async function okSource(owner: UserId, id: SessionId): Promise<NonNullable<Extract<Awaited<ReturnType<SessionRepository['getChatContextSource']>>, { ok: true }>['value']>> {
    const result = await source(owner, id);
    if (!result.ok) {
      throw new Error(`getChatContextSource failed: ${result.error.kind}`);
    }
    return result.value;
  }

  const V1 = {
    systemPrompt: '버전 1 시스템 프롬프트 {{char}}',
    description: '버전 1 설명',
    personality: '버전 1 성격',
    scenario: '버전 1 시나리오',
    exampleDialogs: ['{{user}}: 예시 1', '{{char}}: 예시 2'],
    postHistoryInstructions: '버전 1 후행 지시',
    lang: 'ja',
  } as const satisfies Partial<CharacterContent>;

  it('activeLeafId는 활성 경로의 마지막 메시지 ID이고, 리프가 없으면 null이다 (I6)', async () => {
    const owner = await newOwner();
    const withGreeting = await mkSession(owner, await mkCharacter(owner, '인사 있음', { greeting: '인사' }));
    const withoutGreeting = await mkSession(owner, await mkCharacter(owner, '인사 없음', { greeting: '' }));

    const first = await okSource(owner, withGreeting.id);
    const second = await okSource(owner, withoutGreeting.id);

    expect(first.activeLeafId).toBe((await sessionRow(withGreeting.id)).active_leaf_id);
    expect(first.activeLeafId).toBe(first.activePath.at(-1)?.id);
    expect(second.activeLeafId).toBeNull();
    expect(second.activePath).toEqual([]);
  });

  it('activePath 레코드에 finishReason/errorCode가 실린다', async () => {
    const owner = await newOwner();
    const record = await mkSession(owner, await mkCharacter(owner, '예시 캐릭터', { greeting: '' }));
    const user = await insertMessage(pool(), record.id, { role: 'user', content: '질문' });
    const done = await insertMessage(pool(), record.id, { parentId: user, role: 'assistant', content: '응답' });
    await pool().query("UPDATE messages SET finish_reason = 'stop' WHERE id = $1", [done]);
    const failed = await insertMessage(pool(), record.id, { parentId: done, role: 'assistant', status: 'failed' });
    await pool().query("UPDATE messages SET error_code = 'ollama_unavailable' WHERE id = $1", [failed]);
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, failed]);

    const value = await okSource(owner, record.id);

    expect(value.activePath.map((message) => [message.status, message.finishReason, message.errorCode])).toEqual([
      ['complete', null, null],
      ['complete', 'stop', null],
      ['failed', null, 'ollama_unavailable'],
    ]);
    expect(value.activeLeafId).toBe(failed);
  });

  it('고정된 버전의 전체 텍스트와 식별 정보를 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', V1);
    const record = await mkSession(owner, character, { modelProfileId: MISTRAL });

    const value = await okSource(owner, record.id);

    expect(value.sessionId).toBe(record.id);
    expect(value.modelProfileId).toBe(MISTRAL);
    expect(value.character).toEqual({ id: character.id, name: '예시 캐릭터' });
    expect(value.characterVersion).toEqual({
      id: record.characterVersion.id,
      versionNo: 1,
      lang: 'ja',
      systemPrompt: V1.systemPrompt,
      description: V1.description,
      personality: V1.personality,
      scenario: V1.scenario,
      exampleDialogs: V1.exampleDialogs,
      postHistoryInstructions: V1.postHistoryInstructions,
    });
    expect(value.persona).toBeNull();
  });

  it('나중에 새 버전을 발행해도 대화는 옛 버전의 전체 텍스트를 계속 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', V1);
    const record = await mkSession(owner, character);
    await publish(owner, character.id, 1, {
      systemPrompt: '버전 2 시스템 프롬프트',
      description: '버전 2 설명',
      personality: '버전 2 성격',
      scenario: '버전 2 시나리오',
      exampleDialogs: ['버전 2 예시'],
      postHistoryInstructions: '버전 2 후행 지시',
      lang: 'en',
    });

    const value = await okSource(owner, record.id);

    expect(value.characterVersion.versionNo).toBe(1);
    expect(value.characterVersion.lang).toBe('ja');
    expect(value.characterVersion.systemPrompt).toBe(V1.systemPrompt);
    expect(value.characterVersion.description).toBe(V1.description);
    expect(value.characterVersion.personality).toBe(V1.personality);
    expect(value.characterVersion.scenario).toBe(V1.scenario);
    expect(value.characterVersion.exampleDialogs).toEqual(V1.exampleDialogs);
    expect(value.characterVersion.postHistoryInstructions).toBe(V1.postHistoryInstructions);
    expect(value.characterVersion.id).toBe(record.characterVersion.id);
  });

  it('이름은 고정 버전이 아니라 캐릭터의 현재 이름이다 (이름 변경 반영)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '옛 이름', V1);
    const record = await mkSession(owner, character);
    const renamed = await characters.rename(owner, character.id, '새 이름');
    expect(renamed.ok).toBe(true);

    const value = await okSource(owner, record.id);

    expect(value.character).toEqual({ id: character.id, name: '새 이름' });
    expect(value.characterVersion.systemPrompt).toBe(V1.systemPrompt);
  });

  it('페르소나의 이름과 설명을 돌려준다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersonaWith(owner, '예시 준', '{{user}}는 학생이다.');
    const record = await mkSession(owner, character, { personaId: persona.id });

    const value = await okSource(owner, record.id);

    expect(value.persona).toEqual({ id: persona.id, name: '예시 준', description: '{{user}}는 학생이다.' });
  });

  it('페르소나를 수정하면 현재 값을 돌려준다 (고정되지 않는다)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersonaWith(owner, '이전 이름', '이전 설명');
    const record = await mkSession(owner, character, { personaId: persona.id });
    const updated = await personas.update(owner, persona.id, { name: '새 이름', description: '새 설명' });
    expect(updated.ok).toBe(true);

    const value = await okSource(owner, record.id);

    expect(value.persona).toEqual({ id: persona.id, name: '새 이름', description: '새 설명' });
  });

  it('페르소나가 없으면 persona는 null이다', async () => {
    const owner = await newOwner();
    const record = await mkSession(owner, await mkCharacter(owner));

    expect((await okSource(owner, record.id)).persona).toBeNull();
  });

  it('페르소나를 삭제하면(대화의 persona_id가 NULL이 된다) persona는 null이다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersonaWith(owner, '곧 삭제될 페르소나', '설명');
    const record = await mkSession(owner, character, { personaId: persona.id });
    expect((await personas.remove(owner, persona.id)).ok).toBe(true);

    expect((await okSource(owner, record.id)).persona).toBeNull();
  });

  it('방어: persona_id가 남아 있어도 삭제 표시된 페르소나는 null이다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner);
    const persona = await mkPersonaWith(owner, '삭제 표시된 페르소나', '설명');
    const record = await mkSession(owner, character, { personaId: persona.id });
    await pool().query('UPDATE personas SET deleted_at = now() WHERE id = $1', [persona.id]);
    expect((await sessionRow(record.id)).persona_id).toBe(persona.id);

    const value = await okSource(owner, record.id);

    expect(value.persona).toBeNull();
    // 나머지는 그대로 읽힌다
    expect(value.character.id).toBe(character.id);
  });

  it('activePath는 listActivePath와 같다 (첫 인사와 삽입된 메시지, 형제 가지 제외)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '{{char}}의 첫 인사' });
    const record = await mkSession(owner, character);
    const root = (await messageRows(record.id))[0]?.id ?? '';
    const user1 = await insertMessage(pool(), record.id, { parentId: root, role: 'user', content: '사용자 1' });
    const assistant1 = await insertMessage(pool(), record.id, { parentId: user1, role: 'assistant', content: '응답 1' });
    await insertMessage(pool(), record.id, { parentId: user1, role: 'assistant', content: '응답 1 (다른 가지)' });
    const user2 = await insertMessage(pool(), record.id, { parentId: assistant1, role: 'user', content: '사용자 2', status: 'cancelled' });
    await pool().query("UPDATE messages SET model_profile_id = 'qwen3-8b', edited_at = '2026-02-03T04:05:06Z' WHERE id = $1", [assistant1]);
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, user2]);

    const value = await okSource(owner, record.id);
    const listed = await listPath(owner, record.id);

    expect(listed.ok).toBe(true);
    expect(value.activePath).toEqual(listed.ok ? listed.value : []);
    expect(value.activePath.map((entry) => entry.content)).toEqual(['{{char}}의 첫 인사', '사용자 1', '응답 1', '사용자 2']);
    expect(value.activePath.map((entry) => entry.id)).toEqual([root, user1, assistant1, user2]);
    expect(value.activePath[0]?.role).toBe('assistant');
    expect(value.activePath[3]?.status).toBe('cancelled');
    expect(value.activePath[2]?.editedAt?.toISOString()).toBe('2026-02-03T04:05:06.000Z');
    expect(value.activePath[0]?.createdAt).toBeInstanceOf(Date);
  });

  it('활성 리프가 없으면(빈 첫 인사) activePath는 빈 배열이고 나머지는 읽힌다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '' });
    const record = await mkSession(owner, character);
    expect((await sessionRow(record.id)).active_leaf_id).toBeNull();

    const value = await okSource(owner, record.id);

    expect(value.activePath).toEqual([]);
    expect(value.character.name).toBe('예시 캐릭터');
    expect(value.characterVersion.versionNo).toBe(1);
  });

  it('exampleDialogs는 배열로 돌려준다 (여러 개, 비어 있음)', async () => {
    const owner = await newOwner();
    const withExamples = await mkSession(owner, await mkCharacter(owner, '예시 A', { exampleDialogs: ['하나', '둘', '셋'] }));
    const withoutExamples = await mkSession(owner, await mkCharacter(owner, '예시 B', { exampleDialogs: [] }));

    const first = await okSource(owner, withExamples.id);
    const second = await okSource(owner, withoutExamples.id);

    expect(Array.isArray(first.characterVersion.exampleDialogs)).toBe(true);
    expect(first.characterVersion.exampleDialogs).toEqual(['하나', '둘', '셋']);
    expect(Array.isArray(second.characterVersion.exampleDialogs)).toBe(true);
    expect(second.characterVersion.exampleDialogs).toEqual([]);
  });

  it('없는/삭제된 대화, 삭제된 캐릭터의 대화, 다른 소유자의 대화는 not_found다', async () => {
    const owner = await newOwner();
    const other = await newOwner('example-other');
    const character = await mkCharacter(owner);
    const removed = await mkSession(owner, character);
    const foreign = await mkSession(owner, character);
    const doomed = await mkCharacter(owner, '삭제될 캐릭터');
    const orphaned = await mkSession(owner, doomed);
    await sessions.remove(owner, removed.id);
    await characters.remove(owner, doomed.id);

    expect(await source(owner, removed.id)).toEqual(NOT_FOUND);
    expect(await source(owner, orphaned.id)).toEqual(NOT_FOUND);
    expect(await source(other, foreign.id)).toEqual(NOT_FOUND);
    expect(await source(owner, randomSessionId())).toEqual(NOT_FOUND);
    // 보이는 대화는 영향이 없다
    expect((await source(owner, foreign.id)).ok).toBe(true);
  });

  it('읽기 트랜잭션은 BEGIN에 repeatable read와 read only를 지정하고 잠금 절을 쓰지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '인사' });
    const record = await mkSession(owner, character);
    const statements: string[] = [];

    const result = await recordingSessions(statements).getChatContextSource(owner, record.id);

    expect(result.ok).toBe(true);
    const begins = statements.filter((statement) => /^\s*begin\b/i.test(statement));
    expect(begins).toHaveLength(1);
    expect(begins[0]).toMatch(/\bisolation level repeatable read\b/i);
    expect(begins[0]).toMatch(/\bread only\b/i);
    expect(begins[0]).not.toMatch(/\bread write\b/i);
    // BEGIN이 첫 문장이고 COMMIT이 마지막이다
    expect(statements[0]).toBe(begins[0]);
    expect(statements.at(-1)).toMatch(/^\s*commit\b/i);
    // 읽기 전용: 잠금 절과 쓰기 문장이 없다
    for (const statement of statements) {
      expect(statement).not.toMatch(/\bfor\s+(?:no\s+key\s+update|key\s+share|share|update)\b/i);
      expect(statement).not.toMatch(/^\s*(?:insert|update|delete)\b/i);
    }
    // 본문 읽기 2개: 세션 조인 SELECT와 활성 경로 재귀 CTE
    const reads = statements.filter((statement) => !/^\s*(?:begin|commit|rollback)\b/i.test(statement));
    expect(reads).toHaveLength(2);
    expect(reads[1]).toMatch(/with recursive/i);
  });

  it('리프가 없으면 재귀 CTE를 실행하지 않는다 (세션 읽기 한 번)', async () => {
    const owner = await newOwner();
    const record = await mkSession(owner, await mkCharacter(owner, '예시 캐릭터', { greeting: '' }));
    const statements: string[] = [];

    await recordingSessions(statements).getChatContextSource(owner, record.id);

    const reads = statements.filter((statement) => !/^\s*(?:begin|commit|rollback)\b/i.test(statement));
    expect(reads).toHaveLength(1);
    expect(reads[0]).not.toMatch(/with recursive/i);
  });

  it('대조군: 같은 기록 방식은 옵션 없는 트랜잭션과 다른 격리/접근 모드를 구분해서 보여 준다 (감지가 실제로 동작한다)', async () => {
    const plain: string[] = [];
    const writable: string[] = [];
    const recorder = (target: string[]): ReturnType<typeof drizzle<typeof schema>> =>
      drizzle({
        client: pool(),
        schema,
        logger: {
          logQuery: (query: string): void => {
            target.push(query);
          },
        },
      });

    await recorder(plain).transaction(async (tx) => {
      await tx.execute('select 1');
    });
    await recorder(writable).transaction(
      async (tx) => {
        await tx.execute('select 1');
      },
      { isolationLevel: 'serializable', accessMode: 'read write' },
    );

    expect(plain[0]).toMatch(/^\s*begin\s*$/i);
    expect(plain[0]).not.toMatch(/repeatable read/i);
    expect(plain[0]).not.toMatch(/read only/i);
    expect(writable[0]).toMatch(/isolation level serializable read write/i);
    expect(writable[0]).not.toMatch(/repeatable read/i);
    expect(writable[0]).not.toMatch(/read only/i);
  });

  it('실제 연결에서 read only 트랜잭션이 쓰기를 거부한다 (대조: 같은 옵션을 서버가 강제한다)', async () => {
    const wide = createDbClient(database.postgres.url, { max: 1, applicationName: 'lcc-db-test-readonly' });
    try {
      const failure = await wide.db
        .transaction(
          async (tx) => {
            await tx.execute("update chat_sessions set title = 'x' where false");
          },
          { isolationLevel: 'repeatable read', accessMode: 'read only' },
        )
        .then(
          () => undefined,
          (error: unknown) => error,
        );

      expect(failure).toBeInstanceOf(Error);
      expect(JSON.stringify(failure, Object.getOwnPropertyNames(failure))).toMatch(/read-only transaction|25006/);
    } finally {
      await wide.close();
    }
  });

  it('읽기만 한다: 대화 행(last_active_at, active_leaf_id 포함)과 메시지 행이 호출 전후로 완전히 같다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '인사' });
    const persona = await mkPersonaWith(owner, '예시 준', '설명');
    const record = await mkSession(owner, character, { personaId: persona.id });
    const root = (await messageRows(record.id))[0]?.id ?? '';
    const user1 = await insertMessage(pool(), record.id, { parentId: root, role: 'user', content: '사용자 1' });
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, user1]);
    await setLastActiveAt(record.id, OLD_TIMESTAMP);

    // xmin(행을 마지막으로 쓴 트랜잭션)까지 포함해 비교한다: 값이 같아도 다시 쓰면 xmin이 바뀐다
    const snapshot = async (): Promise<readonly unknown[]> => {
      const sessionsResult = await pool().query<{ row: unknown }>('SELECT jsonb_build_object($$xmin$$, xmin::text, $$row$$, to_jsonb(s)) AS row FROM chat_sessions s ORDER BY s.id');
      const messagesResult = await pool().query<{ row: unknown }>('SELECT jsonb_build_object($$xmin$$, xmin::text, $$row$$, to_jsonb(m)) AS row FROM messages m ORDER BY m.id');
      const personasResult = await pool().query<{ row: unknown }>('SELECT jsonb_build_object($$xmin$$, xmin::text, $$row$$, to_jsonb(p)) AS row FROM personas p ORDER BY p.id');
      const charactersResult = await pool().query<{ row: unknown }>('SELECT jsonb_build_object($$xmin$$, xmin::text, $$row$$, to_jsonb(c)) AS row FROM characters c ORDER BY c.id');
      return [sessionsResult.rows, messagesResult.rows, personasResult.rows, charactersResult.rows];
    };
    const before = await snapshot();

    const first = await okSource(owner, record.id);
    const second = await okSource(owner, record.id);

    expect(first.activePath).toHaveLength(2);
    expect(second).toEqual(first);
    expect(await snapshot()).toEqual(before);
    const row = await sessionRow(record.id);
    expect(row.last_active_at.toISOString()).toBe(OLD_TIMESTAMP);
    expect(row.active_leaf_id).toBe(user1);
  });

  describe('손상된 행은 데이터를 돌려주지 않고 거부한다 (DB-2/DB-3: jsonb/lang 읽기 규칙)', () => {
    // character_versions는 UPDATE 트리거로 불변이고 INSERT는 막지 않는다. 그래서 트리거를 끄지 않고(최소 침습),
    // 저장소를 거치지 않고 잘못된 값의 버전 행을 새로 INSERT한 뒤 대화의 character_version_id만 그 행으로 옮긴다
    // (chat_sessions에는 불변 트리거가 없다). 같은 방법으로 앱 밖에서 쓰인 손상 행을 흉내 낸다.
    async function pinCorruptedVersion(owner: UserId, overrides: { readonly lang?: string; readonly exampleDialogsJson?: string }): Promise<SessionRecord> {
      const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '인사' });
      const record = await mkSession(owner, character);
      const inserted = await pool().query<{ id: string }>(
        `INSERT INTO character_versions (character_id, version_no, lang, example_dialogs, prompt_hash)
         VALUES ($1, 2, $2, $3::jsonb, 'example-hash') RETURNING id`,
        [character.id, overrides.lang ?? 'ko', overrides.exampleDialogsJson ?? '[]'],
      );
      const versionId = inserted.rows[0]?.id;
      if (versionId === undefined) {
        throw new Error('corrupted version insert returned no row');
      }
      await pool().query('UPDATE chat_sessions SET character_version_id = $2 WHERE id = $1', [record.id, versionId]);
      return record;
    }

    // 거부 사유를 검사하려고 프라미스가 던진 값을 그대로 돌려준다. 던지지 않으면 테스트를 실패시킨다
    async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
      try {
        await promise;
      } catch (error: unknown) {
        return error;
      }
      throw new Error('expected the promise to reject');
    }

    it('대조군: 같은 방법으로 만든 올바른 값의 버전 행은 정상적으로 읽힌다 (픽스처가 유효하다)', async () => {
      const owner = await newOwner();
      const record = await pinCorruptedVersion(owner, { lang: 'en', exampleDialogsJson: '["하나"]' });

      const value = await okSource(owner, record.id);

      expect(value.characterVersion.versionNo).toBe(2);
      expect(value.characterVersion.lang).toBe('en');
      expect(value.characterVersion.exampleDialogs).toEqual(['하나']);
    });

    it.each([
      ['숫자 요소 배열 [1]', '[1]'],
      ['객체 {}', '{}'],
      ['문자열 "x"', '"x"'],
      ['null', 'null'],
      ['중첩 배열 [["a"]]', '[["a"]]'],
    ])('example_dialogs가 %s이면 거부한다', async (_label, json) => {
      const owner = await newOwner();
      const record = await pinCorruptedVersion(owner, { exampleDialogsJson: json });

      // 일반 오류(DB 오류 등)가 아니라 zod 검증이 거부해야 통과한다. 값 자체를 파싱하므로 이슈 경로는 비어 있거나 배열 인덱스이고, 코드는 invalid_type이다
      const error = await rejectionOf(sessions.getChatContextSource(owner, record.id));
      expect(error).toBeInstanceOf(ZodError);
      expect(error instanceof ZodError && error.issues.map((issue) => issue.code)).toEqual(['invalid_type']);
    });

    it.each([['xx'], ['KO'], ['']])('lang가 %j이면(ko/en/ja가 아니면) 거부한다', async (lang) => {
      const owner = await newOwner();
      const record = await pinCorruptedVersion(owner, { lang });

      // zod enum 검증(invalid_value)이 거부해야 통과한다
      const error = await rejectionOf(sessions.getChatContextSource(owner, record.id));
      expect(error).toBeInstanceOf(ZodError);
      expect(error instanceof ZodError && error.issues.map((issue) => issue.code)).toEqual(['invalid_value']);
    });

    it('거부한 뒤에도 풀이 정상이다 (읽기 트랜잭션이 정리된다)', async () => {
      const owner = await newOwner();
      const corrupted = await pinCorruptedVersion(owner, { lang: 'xx' });
      const healthy = await mkSession(owner, await mkCharacter(owner, '정상 캐릭터'));

      await expect(sessions.getChatContextSource(owner, corrupted.id)).rejects.toBeInstanceOf(ZodError);

      expect((await sessions.getChatContextSource(owner, healthy.id)).ok).toBe(true);
      const open = await pool().query<{ count: string }>("SELECT count(*)::text AS count FROM pg_stat_activity WHERE datname = current_database() AND state = 'idle in transaction'");
      expect(open.rows[0]?.count).toBe('0');
    });
  });

  it('RR 스냅샷: 문장 (a)와 (b) 사이에 다른 연결이 커밋한 변경(새 리프, 경로 메시지 수정)은 반환값에 보이지 않는다', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '루트 인사' });
    const record = await mkSession(owner, character);
    const root = (await messageRows(record.id))[0]?.id ?? '';
    const user1 = await insertMessage(pool(), record.id, { parentId: root, role: 'user', content: '사용자 1' });
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, user1]);

    // 풀을 감싸 재귀 CTE 문장 (b)를 보내기 직전에, 풀의 다른 연결로 변경을 커밋한다
    let interleaved = 0;
    const realPool = pool();
    function queryText(first: unknown): string {
      if (typeof first === 'string') {
        return first;
      }
      if (typeof first === 'object' && first !== null && 'text' in first && typeof first.text === 'string') {
        return first.text;
      }
      return '';
    }
    async function commitConcurrentChange(): Promise<void> {
      const newLeaf = await insertMessage(realPool, record.id, { parentId: user1, role: 'assistant', content: '동시에 추가된 응답' });
      await realPool.query("UPDATE messages SET content = '동시에 수정됨' WHERE id = $1", [user1]);
      await realPool.query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, newLeaf]);
      interleaved += 1;
    }
    // 함수 속성은 원래 객체에 묶어서 돌려준다 (프록시를 거쳐도 this가 원본이다)
    function bound(target: object, value: unknown): unknown {
      if (typeof value !== 'function') {
        return value;
      }
      return (...args: unknown[]): unknown => Reflect.apply(value, target, args);
    }
    function wrapClient(client: pg.PoolClient): pg.PoolClient {
      return new Proxy(client, {
        get(target, property) {
          const value: unknown = Reflect.get(target, property);
          if (property === 'query') {
            return async (...args: unknown[]): Promise<unknown> => {
              if (/with recursive/i.test(queryText(args[0]))) {
                await commitConcurrentChange();
              }
              const run = bound(target, value);
              if (typeof run !== 'function') {
                throw new TypeError('client.query is not a function');
              }
              return Reflect.apply(run, undefined, args);
            };
          }
          return bound(target, value);
        },
      });
    }
    const wrappedPool = new Proxy(realPool, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property);
        if (property === 'connect') {
          return async (): Promise<pg.PoolClient> => wrapClient(await target.connect());
        }
        return bound(target, value);
      },
    });
    const racing = createSessionRepository(drizzle({ client: wrappedPool, schema }));

    const result = await racing.getChatContextSource(owner, record.id);

    expect(interleaved).toBe(1);
    expect(result.ok).toBe(true);
    const snapshotPath = result.ok ? result.value.activePath : [];
    // 커밋 전 상태: 리프는 user1이고 내용도 원래 값이다
    expect(snapshotPath.map((message) => message.id)).toEqual([root, user1]);
    expect(snapshotPath.map((message) => message.content)).toEqual(['루트 인사', '사용자 1']);
    // 대조군: 변경은 실제로 커밋됐고, 새 읽기는 커밋 후 상태를 본다
    const after = await okSource(owner, record.id);
    expect(after.activePath.map((message) => message.content)).toEqual(['루트 인사', '동시에 수정됨', '동시에 추가된 응답']);
  });
});
