import { randomUUID } from 'node:crypto';

import { CharacterIdSchema, ModelProfileIdSchema, PersonaIdSchema, SessionIdSchema, UserIdSchema } from '@lcc/shared';
import type { CharacterContent, CharacterId, PersonaId, SessionId, UserId } from '@lcc/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createCharacterRepository, createDbClient, createPersonaRepository, createSessionRepository } from '../../src/index.js';
import type {
  CharacterRecord,
  CharacterRepository,
  CreateSessionData,
  PersonaRecord,
  PersonaRepository,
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
    expect(await sessions.listActivePath(owner, record.id)).toEqual({ ok: true, value: [] });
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
    expect(await sessions.listActivePath(owner, hidden.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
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
    expect(await sessions.listActivePath(owner, gone.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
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
    expect(await sessions.listActivePath(other, mine.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect((await sessionRow(mine.id)).deleted_at).toBeNull();
  });

  it('없는 ID는 모든 경로에서 not_found다', async () => {
    const owner = await newOwner();
    const id = randomSessionId();

    expect(await sessions.get(owner, id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.update(owner, id, { title: 'x' })).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.remove(owner, id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.listActivePath(owner, id)).toEqual({ ok: false, error: { kind: 'not_found' } });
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

    const path = await sessions.listActivePath(owner, record.id);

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

    expect(await sessions.listActivePath(owner, record.id)).toEqual({ ok: true, value: [] });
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

    const path = await sessions.listActivePath(owner, record.id);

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

    const path = await sessions.listActivePath(owner, record.id);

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

    const path = await sessions.listActivePath(owner, record.id);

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

    expect(await sessions.listActivePath(owner, target.id)).toEqual({ ok: true, value: [] });
  });

  it('손상된 데이터의 부모 순환도 무한 반복하지 않고 각 메시지를 한 번씩만 돌려준다 (CYCLE 절)', async () => {
    const owner = await newOwner();
    const character = await mkCharacter(owner, '예시 캐릭터', { greeting: '루트' });
    const record = await mkSession(owner, character);
    const root = (await messageRows(record.id))[0]?.id ?? '';
    const middle = await insertMessage(pool(), record.id, { parentId: root, role: 'user', content: '가운데' });
    const leaf = await insertMessage(pool(), record.id, { parentId: middle, role: 'assistant', content: '리프' });
    await pool().query('UPDATE messages SET parent_id = $2 WHERE id = $1', [root, leaf]);
    await pool().query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [record.id, leaf]);

    const path = await sessions.listActivePath(owner, record.id);

    expect(path.ok && path.value.map((message) => message.id).sort()).toEqual([root, middle, leaf].sort());
    expect(path.ok && path.value).toHaveLength(3);
  });

  it('없는/삭제된/다른 소유자/삭제된 캐릭터의 대화는 not_found다 (메시지 행이 남아 있어도)', async () => {
    const owner = await newOwner();
    const other = await newOwner('example-other');
    const character = await mkCharacter(owner);
    const removed = await mkSession(owner, character);
    const foreign = await mkSession(owner, character);
    await sessions.remove(owner, removed.id);

    expect(await sessions.listActivePath(owner, removed.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.listActivePath(other, foreign.id)).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await sessions.listActivePath(owner, randomSessionId())).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(await messageRows(removed.id)).toHaveLength(1);
  });
});
