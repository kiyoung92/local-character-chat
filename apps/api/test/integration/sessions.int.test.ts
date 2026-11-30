import path from 'node:path';
import { Writable } from 'node:stream';

import { loadModelsConfig } from '@lcc/adapters';
import { createDbClient, runMigrations, seedLocalUser } from '@lcc/db';
import type { DbClient } from '@lcc/db';
import {
  ApiErrorSchema,
  CharacterSchema,
  PersonaListResponseSchema,
  PersonaSchema,
  SessionListResponseSchema,
  SessionMessageListResponseSchema,
  SessionSchema,
} from '@lcc/shared';
import type { Character, Persona, Session } from '@lcc/shared';
import { OllamaStub, startPostgres } from '@lcc/testing';
import type { PostgresTestContainer } from '@lcc/testing';
import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { WORKSPACE_ROOT, buildEnv } from '../support.js';

// /api/sessions 종단 간 검증: createApp(Host 허용 목록, mutation guard 포함) + 실제 Postgres + OllamaStub
// AC1~AC3, AC5~AC7, AC9~AC17, AC21, AC31

let postgres: PostgresTestContainer;
let app: NestFastifyApplication;
let seedClient: DbClient;
let stub: OllamaStub;
let modelsPath: string;
const logLines: string[] = [];

const HOST = '127.0.0.1:3000';
const ORIGIN = 'http://127.0.0.1:3000';
const EVIL_ORIGIN = 'http://evil.example';
const JSON_HEADERS = { host: HOST, origin: ORIGIN, 'content-type': 'application/json' } as const;
const BODYLESS_HEADERS = { host: HOST, origin: ORIGIN } as const;
const GET_HEADERS = { host: HOST } as const;

async function bootApp(overrides: Record<string, string> = {}): Promise<NestFastifyApplication> {
  const models = await loadModelsConfig(modelsPath);
  if (!models.ok) {
    throw new Error(models.error.message);
  }
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(...chunk.toString('utf8').split('\n').filter((line) => line !== ''));
      callback();
    },
  });
  const env = buildEnv({ DATABASE_URL: postgres.url, HEALTH_TIMEOUT_MS: '500', OLLAMA_BASE_URL: stub.url, ...overrides });
  const created = await createApp({ env, models: models.value, logger: pino({ level: 'debug' }, sink) });
  created.useLogger(false);
  await created.init();
  await created.getHttpAdapter().getInstance().ready();
  return created;
}

beforeAll(async () => {
  [postgres, stub] = await Promise.all([startPostgres(), OllamaStub.start({ mode: 'ok' })]);
  seedClient = createDbClient(postgres.url, { max: 4, applicationName: 'lcc-api-test-seed' });
  await runMigrations(seedClient.db);
  await seedLocalUser(seedClient.db);
  modelsPath = path.join(WORKSPACE_ROOT, 'config', 'models.yaml');
  app = await bootApp();
});

afterAll(async () => {
  await app.close();
  await seedClient.close();
  await stub.close();
  await postgres.container.stop();
});

beforeEach(async () => {
  // 세션/메시지는 캐릭터 삭제 CASCADE로 함께 비워진다. users(local 시드)는 유지한다.
  await seedClient.pool.query('TRUNCATE personas, characters CASCADE');
  stub.requests.length = 0;
  logLines.length = 0;
});

interface Reply {
  readonly status: number;
  readonly body: string;
}

async function callOn(
  target: NestFastifyApplication,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  options: { readonly headers?: Record<string, string>; readonly payload?: Record<string, unknown> | string } = {},
): Promise<Reply> {
  const defaultHeaders = options.payload !== undefined ? JSON_HEADERS : method === 'GET' ? GET_HEADERS : BODYLESS_HEADERS;
  const response = await target.inject({
    method,
    url,
    headers: options.headers ?? defaultHeaders,
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  });
  return { status: response.statusCode, body: response.body };
}

function call(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  options: { readonly headers?: Record<string, string>; readonly payload?: Record<string, unknown> | string } = {},
): Promise<Reply> {
  return callOn(app, method, url, options);
}

function json(reply: Reply): unknown {
  return JSON.parse(reply.body);
}

function errorOf(reply: Reply) {
  return ApiErrorSchema.parse(json(reply)).error;
}

function content(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    description: '예시 설명',
    personality: '예시 성격',
    scenario: '예시 시나리오',
    greeting: '{{char}}: 안녕하세요, {{user}}!',
    alternateGreetings: ['대체 인사 하나', '대체 인사 둘'],
    exampleDialogs: [],
    systemPrompt: '예시 시스템 프롬프트',
    postHistoryInstructions: '예시 지시',
    lang: 'ko',
    ...overrides,
  };
}

async function createCharacter(name = '예시 캐릭터', overrides: Record<string, unknown> = {}): Promise<Character> {
  const reply = await call('POST', '/api/characters', { payload: { name, ...content(overrides) } });
  expect(reply.status, reply.body).toBe(201);
  return CharacterSchema.parse(json(reply));
}

async function publish(id: string, baseVersionNo: number, overrides: Record<string, unknown> = {}): Promise<Reply> {
  return call('POST', `/api/characters/${id}/versions`, { payload: { baseVersionNo, ...content(overrides) } });
}

async function createPersona(name = '예시 페르소나', isDefault = false): Promise<Persona> {
  const reply = await call('POST', '/api/personas', { payload: { name, isDefault } });
  expect(reply.status, reply.body).toBe(201);
  return PersonaSchema.parse(json(reply));
}

async function createSession(character: Character, overrides: Record<string, unknown> = {}): Promise<Session> {
  const reply = await call('POST', '/api/sessions', {
    payload: { characterId: character.id, characterVersionNo: character.currentVersion.versionNo, ...overrides },
  });
  expect(reply.status, reply.body).toBe(201);
  return SessionSchema.parse(json(reply));
}

async function listSessions(query = ''): Promise<ReturnType<typeof SessionListResponseSchema.parse>['items']> {
  const reply = await call('GET', `/api/sessions${query}`);
  expect(reply.status, reply.body).toBe(200);
  return SessionListResponseSchema.parse(json(reply)).items;
}

async function sessionRow(id: string): Promise<{ readonly last_active_at: Date; readonly deleted_at: Date | null; readonly active_leaf_id: string | null }> {
  const result = await seedClient.pool.query<{ last_active_at: Date; deleted_at: Date | null; active_leaf_id: string | null }>(
    'SELECT last_active_at, deleted_at, active_leaf_id FROM chat_sessions WHERE id = $1',
    [id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error('session row missing');
  }
  return row;
}

async function count(table: string, where = 'TRUE'): Promise<number> {
  const result = await seedClient.pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table} WHERE ${where}`);
  return Number(result.rows[0]?.count ?? '0');
}

describe('종단 간 흐름: 생성 -> 조회 -> 목록 -> 메시지 -> 수정 -> 삭제 -> 404 (AC1, AC2, AC15~AC17, AC21)', () => {
  it('전체 수명 주기가 계약대로 동작한다', async () => {
    const character = await createCharacter('예시 캐릭터');
    const persona = await createPersona('예시 페르소나');

    const created = await createSession(character, { personaId: persona.id, modelProfileId: 'mistral-nemo-12b', greetingIndex: 1 });
    expect(created).toMatchObject({
      title: '',
      greetingIndex: 1,
      modelProfileId: 'mistral-nemo-12b',
      character: { id: character.id, name: '예시 캐릭터' },
      characterVersion: { id: character.currentVersion.id, versionNo: 1, lang: 'ko' },
      persona: { id: persona.id, name: '예시 페르소나' },
    });

    const fetched = await call('GET', `/api/sessions/${created.id}`);
    expect(fetched.status).toBe(200);
    expect(SessionSchema.parse(json(fetched))).toEqual(created);

    const listed = await listSessions();
    expect(listed.map((item) => item.id)).toEqual([created.id]);
    expect(listed[0]?.lastMessagePreview).toBe('대체 인사 하나');

    const messages = await call('GET', `/api/sessions/${created.id}/messages`);
    expect(messages.status).toBe(200);
    const items = SessionMessageListResponseSchema.parse(json(messages)).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ parentId: null, role: 'assistant', content: '대체 인사 하나', status: 'complete', modelProfileId: null, editedAt: null });

    await seedClient.pool.query("UPDATE chat_sessions SET last_active_at = '2020-01-01T00:00:00Z' WHERE id = $1", [created.id]);
    const patched = await call('PATCH', `/api/sessions/${created.id}`, { payload: { title: '  새 제목  ', modelProfileId: 'qwen3-8b' } });
    expect(patched.status).toBe(200);
    expect(SessionSchema.parse(json(patched))).toMatchObject({ title: '새 제목', modelProfileId: 'qwen3-8b', lastActiveAt: '2020-01-01T00:00:00.000Z' });
    expect((await sessionRow(created.id)).last_active_at.toISOString()).toBe('2020-01-01T00:00:00.000Z');

    const deleted = await call('DELETE', `/api/sessions/${created.id}`);
    expect(deleted.status).toBe(204);
    expect(deleted.body).toBe('');
    expect(await count('messages', `session_id = '${created.id}'`)).toBe(1);

    for (const [method, url, payload] of [
      ['GET', `/api/sessions/${created.id}`, undefined],
      ['GET', `/api/sessions/${created.id}/messages`, undefined],
      ['PATCH', `/api/sessions/${created.id}`, { title: 'x' }],
      ['DELETE', `/api/sessions/${created.id}`, undefined],
    ] as const) {
      const reply = await call(method, url, payload === undefined ? {} : { payload });
      expect(reply.status, `${method} ${url}`).toBe(404);
      expect(errorOf(reply)).toEqual({ code: 'NOT_FOUND', message: 'Session not found' });
    }
    expect(await listSessions()).toEqual([]);
  });

  it('기본 생성(페르소나/모델/첫 인사 생략)은 qwen3-8b, 페르소나 null, 첫 인사 원문({{char}} 미치환) 메시지를 만든다', async () => {
    const character = await createCharacter();

    const created = await createSession(character);

    expect(created).toMatchObject({ modelProfileId: 'qwen3-8b', persona: null, greetingIndex: 0 });
    const messages = SessionMessageListResponseSchema.parse(json(await call('GET', `/api/sessions/${created.id}/messages`))).items;
    expect(messages.map((message) => message.content)).toEqual(['{{char}}: 안녕하세요, {{user}}!']);
    expect((await sessionRow(created.id)).active_leaf_id).toBe(messages[0]?.id);
  });

  it('빈 첫 인사 캐릭터는 메시지가 없고 GET messages는 { items: [], nextBefore: null }, 목록 미리보기는 null이다 (AC3)', async () => {
    const character = await createCharacter('빈 인사', { greeting: '', alternateGreetings: [] });

    const created = await createSession(character);

    const messages = await call('GET', `/api/sessions/${created.id}/messages`);
    expect(json(messages)).toEqual({ items: [], nextBefore: null });
    expect((await listSessions())[0]?.lastMessagePreview).toBeNull();
    expect(await count('messages')).toBe(0);
  });
});

describe('오류 응답 (AC4~AC6)', () => {
  it('모델 검증: embed/image/미등록 모델은 400 path modelProfileId이고 아무것도 만들지 않는다', async () => {
    const character = await createCharacter();

    for (const modelProfileId of ['bge-m3', 'flux2-klein-4b', 'nope-1']) {
      const reply = await call('POST', '/api/sessions', { payload: { characterId: character.id, characterVersionNo: 1, modelProfileId } });
      expect(reply.status, modelProfileId).toBe(400);
      expect(errorOf(reply).details).toEqual([{ path: 'modelProfileId', message: '대화에 사용할 수 없는 모델입니다.' }]);
    }
    expect(await count('chat_sessions')).toBe(0);
  });

  it('없는/삭제된 캐릭터와 페르소나는 404 메시지가 구분된다', async () => {
    const character = await createCharacter();
    const persona = await createPersona();
    const doomed = await createCharacter('삭제될 캐릭터');
    await call('DELETE', `/api/characters/${doomed.id}`);
    await call('DELETE', `/api/personas/${persona.id}`);

    const deletedCharacter = await call('POST', '/api/sessions', { payload: { characterId: doomed.id, characterVersionNo: 1 } });
    const deletedPersona = await call('POST', '/api/sessions', { payload: { characterId: character.id, characterVersionNo: 1, personaId: persona.id } });
    const missingCharacter = await call('POST', '/api/sessions', { payload: { characterId: '00000000-0000-4000-8000-000000000009', characterVersionNo: 1 } });

    expect(errorOf(deletedCharacter)).toEqual({ code: 'NOT_FOUND', message: 'Character not found' });
    expect(errorOf(missingCharacter)).toEqual({ code: 'NOT_FOUND', message: 'Character not found' });
    expect(deletedPersona.status).toBe(404);
    expect(errorOf(deletedPersona)).toEqual({ code: 'NOT_FOUND', message: 'Persona not found' });
    expect(await count('chat_sessions')).toBe(0);
  });

  it('발행 후 이전 버전 번호로 만들면 409 "Character version is out of date"이고 details가 없다', async () => {
    const character = await createCharacter();
    expect((await publish(character.id, 1, { description: '버전 2' })).status).toBe(201);

    const stale = await call('POST', '/api/sessions', { payload: { characterId: character.id, characterVersionNo: 1 } });
    const fresh = await call('POST', '/api/sessions', { payload: { characterId: character.id, characterVersionNo: 2 } });

    expect(stale.status).toBe(409);
    expect(errorOf(stale)).toEqual({ code: 'CONFLICT', message: 'Character version is out of date' });
    expect(fresh.status).toBe(201);
    expect(SessionSchema.parse(json(fresh)).characterVersion.versionNo).toBe(2);
    expect(await count('chat_sessions')).toBe(1);
  });

  it('고정 버전에 없는 첫 인사 번호는 400 path greetingIndex이고, 오류 우선순위는 404 > 409 > 400 > 페르소나 404다', async () => {
    const character = await createCharacter('예시', { alternateGreetings: ['하나'] });
    const ghostPersona = '00000000-0000-4000-8000-000000000008';

    const range = await call('POST', '/api/sessions', { payload: { characterId: character.id, characterVersionNo: 1, greetingIndex: 2 } });
    const conflictFirst = await call('POST', '/api/sessions', { payload: { characterId: character.id, characterVersionNo: 7, greetingIndex: 2, personaId: ghostPersona } });
    const rangeBeforePersona = await call('POST', '/api/sessions', { payload: { characterId: character.id, characterVersionNo: 1, greetingIndex: 2, personaId: ghostPersona } });
    const personaLast = await call('POST', '/api/sessions', { payload: { characterId: character.id, characterVersionNo: 1, personaId: ghostPersona } });

    expect(range.status).toBe(400);
    expect(errorOf(range).details).toEqual([{ path: 'greetingIndex', message: '선택한 첫 인사가 이 캐릭터 버전에 없습니다.' }]);
    expect(conflictFirst.status).toBe(409);
    expect(rangeBeforePersona.status).toBe(400);
    expect(personaLast.status).toBe(404);
    expect(await count('chat_sessions')).toBe(0);
  });

  it('PATCH 검증: 빈 객체/personaId/rerankMode/긴 제목/NUL/서로게이트는 400이고 행이 바뀌지 않는다', async () => {
    const character = await createCharacter();
    const created = await createSession(character);
    const before = await sessionRow(created.id);

    const bodies: readonly (readonly [string, Record<string, unknown> | string])[] = [
      ['빈 객체', {}],
      ['personaId', { personaId: null }],
      ['rerankMode', { rerankMode: 'on' }],
      ['81자 제목', { title: '가'.repeat(81) }],
      ['NUL 제목', JSON.stringify({ title: 'a\u0000b' })],
      ['서로게이트 제목', '{"title":"a\\ud800b"}'],
      ['embed 모델', { modelProfileId: 'bge-m3' }],
    ];
    for (const [label, payload] of bodies) {
      const reply = await call('PATCH', `/api/sessions/${created.id}`, { payload });
      expect(reply.status, label).toBe(400);
    }
    expect(await sessionRow(created.id)).toEqual(before);
    expect(await count('chat_sessions', "title <> ''")).toBe(0);
  });

  it('GET :id/messages?before=는 활성 경로 위의 메시지만 받는다: 대화 ID(경로 밖)는 400 path before, 잘못된 id/limit 쿼리도 400이다 (I6 AC18)', async () => {
    const character = await createCharacter();
    const created = await createSession(character);

    const offPath = await call('GET', `/api/sessions/${created.id}/messages?before=${created.id}`);
    expect(offPath.status).toBe(400);
    expect(errorOf(offPath).details).toEqual([{ path: 'before', message: '이 대화의 메시지 목록에 없는 메시지입니다.' }]);
    expect((await call('GET', '/api/sessions/not-a-uuid')).status).toBe(400);
    for (const limit of ['0', '201', 'abc', '1e1', '%205', '1&limit=2']) {
      expect((await call('GET', `/api/sessions?limit=${limit}`)).status, limit).toBe(400);
      expect((await call('GET', `/api/sessions/${created.id}/messages?limit=${limit}`)).status, limit).toBe(400);
    }
  });

  it('GET :id/messages 페이지: limit와 before 커서로 활성 경로 전체를 빠짐없이 읽는다 (nextBefore 체인, 루트에서 null)', async () => {
    const character = await createCharacter('페이지 캐릭터', { greeting: '', alternateGreetings: [] });
    const created = await createSession(character);
    let parent: string | null = null;
    for (let index = 1; index <= 7; index += 1) {
      const inserted: { rows: { id: string }[] } = await seedClient.pool.query(
        "INSERT INTO messages (id, session_id, parent_id, role, status, content) VALUES (gen_random_uuid(), $1, $2, $3, 'complete', $4) RETURNING id",
        [created.id, parent, index % 2 === 1 ? 'user' : 'assistant', `메시지 ${String(index)}`],
      );
      parent = inserted.rows[0]?.id ?? null;
    }
    await seedClient.pool.query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [created.id, parent]);

    const collected: string[][] = [];
    let url = `/api/sessions/${created.id}/messages?limit=3`;
    for (let guard = 0; guard < 5; guard += 1) {
      const body = SessionMessageListResponseSchema.parse(json(await call('GET', url)));
      collected.unshift(body.items.map((message) => message.content));
      if (body.nextBefore === null) {
        break;
      }
      url = `/api/sessions/${created.id}/messages?limit=3&before=${body.nextBefore}`;
    }

    expect(collected).toEqual([['메시지 1'], ['메시지 2', '메시지 3', '메시지 4'], ['메시지 5', '메시지 6', '메시지 7']]);
  });
});

describe('AC7: 세션 API는 Ollama에 요청하지 않는다', () => {
  it('생성/조회/목록/수정/메시지/삭제 어느 것도 OllamaStub에 요청을 보내지 않는다', async () => {
    const character = await createCharacter();
    stub.requests.length = 0;

    const created = await createSession(character, { modelProfileId: 'mistral-nemo-12b' });
    await call('GET', `/api/sessions/${created.id}`);
    await listSessions();
    await call('PATCH', `/api/sessions/${created.id}`, { payload: { modelProfileId: 'gemma3-12b', title: 't' } });
    await call('GET', `/api/sessions/${created.id}/messages`);
    await call('DELETE', `/api/sessions/${created.id}`);

    expect(stub.requests).toEqual([]);
  });

  it('Ollama가 내려가 있거나 미설치 모델이어도 생성/수정이 성공한다 (설치 여부를 검증하지 않는다)', async () => {
    const offline = await bootApp({ OLLAMA_BASE_URL: 'http://127.0.0.1:1' });
    try {
      const character = await createCharacter();
      // stub은 gemma3-12b를 설치하지 않았다(qwen3:8b, bge-m3만 설치)
      const created = await callOn(offline, 'POST', '/api/sessions', { payload: { characterId: character.id, characterVersionNo: 1, modelProfileId: 'gemma3-12b' } });
      expect(created.status, created.body).toBe(201);
      const id = SessionSchema.parse(json(created)).id;
      const patched = await callOn(offline, 'PATCH', `/api/sessions/${id}`, { payload: { modelProfileId: 'mistral-nemo-12b' } });
      expect(patched.status, patched.body).toBe(200);
    } finally {
      await offline.close();
    }
    expect(stub.requests).toEqual([]);
  });
});

describe('목록 (AC14)', () => {
  it('last_active_at 내림차순 + id 오름차순, characterId 필터, limit을 적용한다', async () => {
    const first = await createCharacter('첫째');
    const second = await createCharacter('둘째');
    const a = await createSession(first);
    const b = await createSession(first);
    const c = await createSession(second);
    const d = await createSession(second);
    const times = new Map([
      [a.id, '2026-01-03T00:00:00Z'],
      [b.id, '2026-01-01T00:00:00Z'],
      [c.id, '2026-01-03T00:00:00Z'],
      [d.id, '2026-01-02T00:00:00Z'],
    ]);
    for (const [id, at] of times) {
      await seedClient.pool.query('UPDATE chat_sessions SET last_active_at = $2 WHERE id = $1', [id, at]);
    }
    const tied = [a.id, c.id].sort();

    expect((await listSessions()).map((item) => item.id)).toEqual([...tied, d.id, b.id]);
    expect((await listSessions('?limit=2')).map((item) => item.id)).toEqual(tied);
    expect((await listSessions(`?characterId=${first.id}`)).map((item) => item.id)).toEqual([a.id, b.id]);
    expect((await listSessions(`?characterId=${second.id}&limit=1`)).map((item) => item.id)).toEqual([c.id]);
    expect(await listSessions('?characterId=00000000-0000-4000-8000-000000000009')).toEqual([]);
  });

  it('미리보기는 첫 인사 원문을 200자로 자르고 {{char}}를 치환하지 않는다', async () => {
    const long = await createCharacter('긴 인사', { greeting: `{{char}} ${'가'.repeat(300)}`, alternateGreetings: [] });
    await createSession(long);

    const [item] = await listSessions();

    expect(Array.from(item?.lastMessagePreview ?? '')).toHaveLength(200);
    expect(item?.lastMessagePreview?.startsWith('{{char}} 가')).toBe(true);
  });
});

describe('가시성과 개수 (AC13, AC17, AC30, AC31)', () => {
  it('캐릭터를 삭제하면 그 대화는 목록/조회/메시지/수정/삭제 모두 404이고 페르소나 대화 수에서 빠진다', async () => {
    const character = await createCharacter('삭제될 캐릭터');
    const kept = await createCharacter('유지');
    const persona = await createPersona();
    const hidden = await createSession(character, { personaId: persona.id });
    const visible = await createSession(kept, { personaId: persona.id });
    const personaCount = async (): Promise<number | undefined> => {
      const reply = await call('GET', '/api/personas');
      return PersonaListResponseSchema.parse(json(reply)).items.find((item) => item.id === persona.id)?.sessionCount;
    };
    expect(await personaCount()).toBe(2);

    expect((await call('DELETE', `/api/characters/${character.id}`)).status).toBe(204);

    expect((await listSessions()).map((item) => item.id)).toEqual([visible.id]);
    expect(await personaCount()).toBe(1);
    for (const [method, url, payload] of [
      ['GET', `/api/sessions/${hidden.id}`, undefined],
      ['GET', `/api/sessions/${hidden.id}/messages`, undefined],
      ['PATCH', `/api/sessions/${hidden.id}`, { title: 'x' }],
      ['DELETE', `/api/sessions/${hidden.id}`, undefined],
    ] as const) {
      const reply = await call(method, url, payload === undefined ? {} : { payload });
      expect(reply.status, `${method} ${url}`).toBe(404);
    }
    expect((await sessionRow(hidden.id)).deleted_at).toBeNull();
  });

  it('캐릭터 상세 sessionCount와 캐릭터별 대화 목록은 대화 삭제 후 함께 줄어든다', async () => {
    const character = await createCharacter();
    const a = await createSession(character);
    await createSession(character);
    const countOf = async (): Promise<number> => CharacterSchema.parse(json(await call('GET', `/api/characters/${character.id}`))).sessionCount;
    expect(await countOf()).toBe(2);

    await call('DELETE', `/api/sessions/${a.id}`);

    expect(await countOf()).toBe(1);
    expect((await listSessions(`?characterId=${character.id}`)).map((item) => item.id)).toHaveLength(1);
  });

  it('페르소나를 삭제하면 대화는 persona null로 계속 보인다 (AC31)', async () => {
    const character = await createCharacter();
    const persona = await createPersona();
    const created = await createSession(character, { personaId: persona.id });
    expect(created.persona?.id).toBe(persona.id);

    expect((await call('DELETE', `/api/personas/${persona.id}`)).status).toBe(204);

    const fetched = SessionSchema.parse(json(await call('GET', `/api/sessions/${created.id}`)));
    expect(fetched.persona).toBeNull();
    expect((await listSessions())[0]?.persona).toBeNull();
    expect(await count('chat_sessions', 'persona_id IS NOT NULL')).toBe(0);
  });
});

describe('변경 요청 가드 (AC18, DB 변경 없음)', () => {
  it('교차 출처 POST/PATCH/DELETE는 403이고 세션이 만들어지거나 바뀌지 않는다', async () => {
    const character = await createCharacter();
    const created = await createSession(character);
    const before = await sessionRow(created.id);
    const evilJson = { host: HOST, origin: EVIL_ORIGIN, 'content-type': 'application/json' };

    const post = await call('POST', '/api/sessions', { headers: evilJson, payload: { characterId: character.id, characterVersionNo: 1 } });
    const patch = await call('PATCH', `/api/sessions/${created.id}`, { headers: evilJson, payload: { title: 'evil' } });
    const del = await call('DELETE', `/api/sessions/${created.id}`, { headers: { host: HOST, origin: EVIL_ORIGIN } });

    expect([post.status, patch.status, del.status]).toEqual([403, 403, 403]);
    expect(await count('chat_sessions')).toBe(1);
    expect(await sessionRow(created.id)).toEqual(before);
  });

  it('text/plain 본문은 415이고 허용되지 않은 Host는 421이다', async () => {
    const character = await createCharacter();

    const plain = await call('POST', '/api/sessions', {
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'text/plain' },
      payload: JSON.stringify({ characterId: character.id, characterVersionNo: 1 }),
    });
    const badHost = await call('GET', '/api/sessions', { headers: { host: 'evil.example' } });

    expect(plain.status).toBe(415);
    expect(badHost.status).toBe(421);
    expect(await count('chat_sessions')).toBe(0);
  });
});

describe('AC12: 혼합 동시성 (생성 + 페르소나 삭제 + 캐릭터 삭제 + 발행) 에서 500/데드락이 없다', () => {
  const CREATE_COUNT = 20;

  function expectNoServerErrorsInLogs(captured: readonly unknown[]): void {
    const logged = `${logLines.join('\n')}\n${JSON.stringify(captured)}`;
    expect(logged).not.toContain('40P01');
    expect(logged).not.toMatch(/deadlock/i);
  }

  async function withCapturedNestLogs<T>(run: () => Promise<T>): Promise<{ readonly value: T; readonly captured: unknown[][] }> {
    const captured: unknown[][] = [];
    Logger.overrideLogger({
      log: (...args: unknown[]) => captured.push(args),
      warn: (...args: unknown[]) => captured.push(args),
      error: (...args: unknown[]) => captured.push(args),
    });
    try {
      return { value: await run(), captured };
    } finally {
      Logger.overrideLogger(false);
    }
  }

  function createCall(character: Character, versionNo: number, personaId: string | null): Promise<Reply> {
    return call('POST', '/api/sessions', {
      payload: { characterId: character.id, characterVersionNo: versionNo, personaId, modelProfileId: 'qwen3-8b' },
    });
  }

  function assertCreateOutcome(reply: Reply): void {
    expect([201, 404, 409], reply.body).toContain(reply.status);
    if (reply.status === 404) {
      expect(['Character not found', 'Persona not found']).toContain(errorOf(reply).message);
    }
    if (reply.status === 409) {
      expect(errorOf(reply)).toEqual({ code: 'CONFLICT', message: 'Character version is out of date' });
    }
  }

  it('생성 20개 + 페르소나 삭제 + 발행을 동시에 보내면 생성은 201/404/409만이고 삭제된 페르소나를 가리키는 대화가 없다', async () => {
    const character = await createCharacter();
    const persona = await createPersona();

    const { value: replies, captured } = await withCapturedNestLogs(() =>
      Promise.all([
        ...Array.from({ length: CREATE_COUNT }, (_unused, index) => createCall(character, index % 2 === 0 ? 1 : 2, index % 4 < 2 ? persona.id : null)),
        call('DELETE', `/api/personas/${persona.id}`),
        publish(character.id, 1, { description: '동시 발행' }),
      ]),
    );

    const creates = replies.slice(0, CREATE_COUNT);
    for (const reply of creates) {
      assertCreateOutcome(reply);
    }
    expect(replies[CREATE_COUNT]?.status).toBe(204);
    expect(replies[CREATE_COUNT + 1]?.status).toBe(201);
    expect(replies.every((reply) => reply.status < 500)).toBe(true);
    expect(await count('chat_sessions', 'persona_id IS NOT NULL')).toBe(0);
    const dangling = await count('chat_sessions s JOIN personas p ON p.id = s.persona_id', 'p.deleted_at IS NOT NULL');
    expect(dangling).toBe(0);
    expect(await count('chat_sessions')).toBe(creates.filter((reply) => reply.status === 201).length);
    expectNoServerErrorsInLogs(captured);
  });

  it('생성 20개 + 캐릭터 삭제를 동시에 보내면 생성은 201/404만이고 삭제 후 대화는 보이지 않는다', async () => {
    const character = await createCharacter();
    const persona = await createPersona();

    const { value: replies, captured } = await withCapturedNestLogs(() =>
      Promise.all([
        ...Array.from({ length: CREATE_COUNT }, (_unused, index) => createCall(character, 1, index % 2 === 0 ? persona.id : null)),
        call('DELETE', `/api/characters/${character.id}`),
      ]),
    );

    for (const reply of replies.slice(0, CREATE_COUNT)) {
      expect([201, 404], reply.body).toContain(reply.status);
    }
    expect(replies[CREATE_COUNT]?.status).toBe(204);
    expect(await listSessions()).toEqual([]);
    expectNoServerErrorsInLogs(captured);
  });

  it('생성 + 페르소나 삭제 + 캐릭터 삭제 + 발행을 한꺼번에 보내도 5xx가 없고 로그에 40P01이 없다 (3회 반복)', async () => {
    for (let round = 0; round < 3; round += 1) {
      const character = await createCharacter(`동시성 ${String(round)}`);
      const persona = await createPersona(`동시 페르소나 ${String(round)}`);

      const { value: replies, captured } = await withCapturedNestLogs(() =>
        Promise.all([
          ...Array.from({ length: CREATE_COUNT }, (_unused, index) => createCall(character, index % 3 === 0 ? 2 : 1, index % 2 === 0 ? persona.id : null)),
          call('DELETE', `/api/personas/${persona.id}`),
          call('DELETE', `/api/characters/${character.id}`),
          publish(character.id, 1, { description: `발행 ${String(round)}` }),
        ]),
      );

      for (const reply of replies.slice(0, CREATE_COUNT)) {
        assertCreateOutcome(reply);
      }
      // 삭제는 둘 다 한 번씩 성공하고, 발행은 삭제 전이면 201, 후면 404
      expect(replies[CREATE_COUNT]?.status).toBe(204);
      expect(replies[CREATE_COUNT + 1]?.status).toBe(204);
      expect([201, 404]).toContain(replies[CREATE_COUNT + 2]?.status);
      expect(replies.every((reply) => reply.status < 500)).toBe(true);
      expect(await listSessions()).toEqual([]);
      expect(await count('chat_sessions s JOIN personas p ON p.id = s.persona_id', 'p.deleted_at IS NOT NULL')).toBe(0);
      expectNoServerErrorsInLogs(captured);
    }
  });
});
