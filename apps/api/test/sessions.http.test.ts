import { randomUUID } from 'node:crypto';

import type { NestApplicationOptions } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  API_ERROR_CODES,
  ApiErrorSchema,
  CharacterIdSchema,
  CharacterVersionIdSchema,
  LOCAL_USER_ID,
  newMessageId,
  ModelProfileIdSchema,
  PersonaIdSchema,
  SessionIdSchema,
  SessionListResponseSchema,
  SessionMessageListResponseSchema,
  SessionSchema,
  err,
  ok,
} from '@lcc/shared';
import type { MessageId, Result, SessionId } from '@lcc/shared';
import type { SessionMessagePage, SessionMessageRecord, SessionRecord, SessionRepository, SessionSummaryRecord } from '@lcc/db';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { API_GLOBAL_PREFIX, createApiFastifyAdapter } from '../src/app.factory.js';
import { AppModule } from '../src/app.module.js';
import { registerHostAllowlist } from '../src/common/host-allowlist.js';
import { registerMutationGuard } from '../src/common/mutation-guard.js';
import { SESSION_REPOSITORY } from '../src/sessions/sessions.service.js';
import { buildRuntimeConfig, silentLogger } from './support.js';

// /api/sessions 컨트롤러 + 서비스 + 파이프 + 필터 + Host 허용 목록 + mutation guard를 가짜 저장소로 검증한다 (DB 없음).
// 모델 레지스트리 규칙은 실제 config/models.yaml을 쓴다.

const APP_OPTIONS: Readonly<Pick<NestApplicationOptions, 'logger'>> = { logger: false };
const HOST = '127.0.0.1:3000';
const ORIGIN = 'http://127.0.0.1:3000';
const EVIL_ORIGIN = 'http://evil.example';
const JSON_HEADERS = { host: HOST, origin: ORIGIN, 'content-type': 'application/json' } as const;
const BODYLESS_HEADERS = { host: HOST, origin: ORIGIN } as const;
const GET_HEADERS = { host: HOST } as const;
const SECRET_MARKER = 'example-internal-marker';
const MODEL_NOT_SELECTABLE = '대화에 사용할 수 없는 모델입니다.';
const CREATED_AT = new Date('2026-01-02T03:04:05.678Z');
const LAST_ACTIVE_AT = new Date('2026-01-03T04:05:06.789Z');

const CHARACTER_ID = CharacterIdSchema.parse(randomUUID());
const PERSONA_ID = PersonaIdSchema.parse(randomUUID());

function record(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: SessionIdSchema.parse(randomUUID()),
    title: '',
    greetingIndex: 0,
    modelProfileId: ModelProfileIdSchema.parse('qwen3-8b'),
    lastActiveAt: LAST_ACTIVE_AT,
    createdAt: CREATED_AT,
    character: { id: CHARACTER_ID, name: '예시 캐릭터' },
    characterVersion: { id: CharacterVersionIdSchema.parse(randomUUID()), versionNo: 1, lang: 'ko' },
    persona: null,
    ...overrides,
  };
}

function summary(overrides: Partial<SessionSummaryRecord> = {}): SessionSummaryRecord {
  return {
    id: SessionIdSchema.parse(randomUUID()),
    title: '',
    modelProfileId: ModelProfileIdSchema.parse('qwen3-8b'),
    lastActiveAt: LAST_ACTIVE_AT,
    createdAt: CREATED_AT,
    character: { id: CHARACTER_ID, name: '예시 캐릭터' },
    characterVersion: { id: CharacterVersionIdSchema.parse(randomUUID()), versionNo: 1, lang: 'ko' },
    persona: null,
    lastMessagePreview: null,
    ...overrides,
  };
}

function messageRecord(overrides: Partial<SessionMessageRecord> = {}): SessionMessageRecord {
  return {
    id: newMessageId(),
    parentId: null,
    role: 'assistant',
    content: '{{char}}: 안녕, {{user}}',
    status: 'complete',
    modelProfileId: null,
    finishReason: null,
    errorCode: null,
    createdAt: CREATED_AT,
    editedAt: null,
    ...overrides,
  };
}

function page(items: readonly SessionMessageRecord[], nextBefore: MessageId | null = null): Result<SessionMessagePage, never> {
  return ok({ items, nextBefore });
}

interface FakeRepository extends SessionRepository {
  readonly create: ReturnType<typeof vi.fn<SessionRepository['create']>>;
  readonly list: ReturnType<typeof vi.fn<SessionRepository['list']>>;
  readonly get: ReturnType<typeof vi.fn<SessionRepository['get']>>;
  readonly update: ReturnType<typeof vi.fn<SessionRepository['update']>>;
  readonly remove: ReturnType<typeof vi.fn<SessionRepository['remove']>>;
  readonly listActivePath: ReturnType<typeof vi.fn<SessionRepository['listActivePath']>>;
  readonly getChatContextSource: ReturnType<typeof vi.fn<SessionRepository['getChatContextSource']>>;
}

function fakeRepository(overrides: Partial<SessionRepository> = {}): FakeRepository {
  return {
    create: vi.fn<SessionRepository['create']>(overrides.create ?? (() => Promise.resolve(ok(record())))),
    list: vi.fn<SessionRepository['list']>(overrides.list ?? (() => Promise.resolve([]))),
    get: vi.fn<SessionRepository['get']>(overrides.get ?? (() => Promise.resolve(ok(record())))),
    update: vi.fn<SessionRepository['update']>(overrides.update ?? (() => Promise.resolve(ok(record())))),
    remove: vi.fn<SessionRepository['remove']>(overrides.remove ?? (() => Promise.resolve(ok(undefined)))),
    listActivePath: vi.fn<SessionRepository['listActivePath']>(overrides.listActivePath ?? (() => Promise.resolve(page([])))),
    // I5의 읽기 경로는 GET /messages가 쓰지 않는다 (전송 서비스만 쓴다). 기본값은 not_found
    getChatContextSource: vi.fn<SessionRepository['getChatContextSource']>(
      overrides.getChatContextSource ?? (() => Promise.resolve(err({ kind: 'not_found' }))),
    ),
  };
}

function expectUntouched(repository: FakeRepository): void {
  expect(repository.create).not.toHaveBeenCalled();
  expect(repository.list).not.toHaveBeenCalled();
  expect(repository.get).not.toHaveBeenCalled();
  expect(repository.update).not.toHaveBeenCalled();
  expect(repository.remove).not.toHaveBeenCalled();
  expect(repository.listActivePath).not.toHaveBeenCalled();
  expect(repository.getChatContextSource).not.toHaveBeenCalled();
}

const apps: NestFastifyApplication[] = [];

async function createTestApp(repository: SessionRepository): Promise<NestFastifyApplication> {
  const config = await buildRuntimeConfig();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] })
    .overrideProvider(SESSION_REPOSITORY)
    .useValue(repository)
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(createApiFastifyAdapter(), APP_OPTIONS);
  // createApp과 같은 순서: Host 허용 목록(421) -> mutation guard(403/415) -> 전역 접두사
  const fastify = app.getHttpAdapter().getInstance();
  registerHostAllowlist(fastify, config.env.allowedHosts, silentLogger());
  registerMutationGuard(fastify, config.env.allowedHosts, silentLogger());
  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  await app.init();
  await fastify.ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function errorBody(raw: string) {
  return ApiErrorSchema.parse(JSON.parse(raw)).error;
}

const VALID_CREATE = { characterId: CHARACTER_ID, characterVersionNo: 1 } as const;
const sessionId: SessionId = SessionIdSchema.parse(randomUUID());

describe('GET /api/sessions', () => {
  it('빈 목록이면 200 { items: [] }이고 기본 limit 200, 현재 사용자로 조회한다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: '/api/sessions', headers: GET_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(JSON.parse(response.body)).toEqual({ items: [] });
    expect(repository.list).toHaveBeenCalledWith(LOCAL_USER_ID, { characterId: undefined, limit: 200 });
  });

  it('저장소 기록을 DTO로 바꾼다 (Date는 ISO 문자열, 미리보기/페르소나 포함)', async () => {
    const withPersona = summary({
      title: '예시 제목',
      persona: { id: PERSONA_ID, name: '예시 페르소나' },
      lastMessagePreview: '{{char}}: 안녕',
    });
    const repository = fakeRepository({ list: () => Promise.resolve([withPersona, summary()]) });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: '/api/sessions', headers: GET_HEADERS });

    expect(response.statusCode).toBe(200);
    const body = SessionListResponseSchema.parse(JSON.parse(response.body));
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toEqual({
      id: withPersona.id,
      title: '예시 제목',
      character: withPersona.character,
      characterVersion: withPersona.characterVersion,
      persona: { id: PERSONA_ID, name: '예시 페르소나' },
      modelProfileId: 'qwen3-8b',
      lastMessagePreview: '{{char}}: 안녕',
      lastActiveAt: '2026-01-03T04:05:06.789Z',
      createdAt: '2026-01-02T03:04:05.678Z',
    });
    expect(body.items[1]?.lastMessagePreview).toBeNull();
    expect(body.items[1]?.persona).toBeNull();
  });

  it('?characterId=&limit=20을 저장소에 넘긴다 (limit은 숫자)', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/sessions?characterId=${CHARACTER_ID}&limit=20`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(repository.list).toHaveBeenCalledWith(LOCAL_USER_ID, { characterId: CHARACTER_ID, limit: 20 });
  });

  it.each([
    ['limit=1', 1],
    ['limit=200', 200],
  ])('경계값 ?%s는 통과한다', async (query, expected) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/sessions?${query}`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(repository.list).toHaveBeenCalledWith(LOCAL_USER_ID, { characterId: undefined, limit: expected });
  });

  it.each([
    ['limit=0', 'limit'],
    ['limit=201', 'limit'],
    ['limit=abc', 'limit'],
    ['limit=1e1', 'limit'],
    ['limit=%205', 'limit'],
    ['limit=5%20', 'limit'],
    ['limit=-1', 'limit'],
    ['limit=1.5', 'limit'],
    ['limit=', 'limit'],
    ['limit=1&limit=2', 'limit'],
    ['limit=20&limit=abc', 'limit'],
    ['characterId=not-a-uuid', 'characterId'],
    ['characterId=', 'characterId'],
    ['before=2026-01-01', ''],
    ['offset=1', ''],
    ['limit=5&cursor=x', ''],
  ])('잘못된 쿼리 ?%s는 400 VALIDATION_FAILED(path %j)이고 저장소를 호출하지 않는다', async (query, path) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/sessions?${query}`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details?.map((detail) => detail.path)).toContain(path);
    expectUntouched(repository);
  });

  it('limit 오류 메시지는 한국어다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'GET', url: '/api/sessions?limit=0', headers: GET_HEADERS });

    expect(errorBody(response.body).details).toEqual([{ path: 'limit', message: 'limit은 1~200 사이의 정수여야 합니다.' }]);
  });

  it('Origin/Sec-Fetch-Site 없이도(GET) 통과한다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'GET', url: '/api/sessions', headers: { ...GET_HEADERS, origin: EVIL_ORIGIN, 'sec-fetch-site': 'cross-site' } });

    expect(response.statusCode).toBe(200);
  });

  it('저장소가 던지면 500 INTERNAL이고 내부 정보가 응답에 없다', async () => {
    const app = await createTestApp(fakeRepository({ list: () => Promise.reject(new Error(`select failed ${SECRET_MARKER}`)) }));

    const response = await app.inject({ method: 'GET', url: '/api/sessions', headers: GET_HEADERS });

    expect(response.statusCode).toBe(500);
    expect(errorBody(response.body)).toEqual({ code: 'INTERNAL', message: 'Internal server error' });
    expect(response.body).not.toContain(SECRET_MARKER);
  });
});

describe('POST /api/sessions: 성공과 기본값 (AC1)', () => {
  it('최소 본문은 201과 Session DTO를 돌려주고 기본값(페르소나 null, 모델 qwen3-8b, 첫 인사 0)으로 저장소를 호출한다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: VALID_CREATE });

    expect(response.statusCode).toBe(201);
    const session = SessionSchema.parse(JSON.parse(response.body));
    expect(session).toMatchObject({
      title: '',
      greetingIndex: 0,
      persona: null,
      modelProfileId: 'qwen3-8b',
      lastActiveAt: '2026-01-03T04:05:06.789Z',
      createdAt: '2026-01-02T03:04:05.678Z',
    });
    expect(repository.create).toHaveBeenCalledTimes(1);
    expect(repository.create).toHaveBeenCalledWith(LOCAL_USER_ID, {
      characterId: CHARACTER_ID,
      characterVersionNo: 1,
      personaId: null,
      modelProfileId: 'qwen3-8b',
      greetingIndex: 0,
    });
  });

  it('모든 필드를 지정하면 그대로 저장소에 넘긴다 (chat 전용 mistral-nemo-12b 허용)', async () => {
    const repository = fakeRepository({
      create: () => Promise.resolve(ok(record({ modelProfileId: ModelProfileIdSchema.parse('mistral-nemo-12b'), greetingIndex: 2, persona: { id: PERSONA_ID, name: '예시 페르소나' } }))),
    });
    const app = await createTestApp(repository);

    const response = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: JSON_HEADERS,
      payload: { ...VALID_CREATE, characterVersionNo: 3, personaId: PERSONA_ID, modelProfileId: 'mistral-nemo-12b', greetingIndex: 2 },
    });

    expect(response.statusCode).toBe(201);
    expect(repository.create).toHaveBeenCalledWith(LOCAL_USER_ID, {
      characterId: CHARACTER_ID,
      characterVersionNo: 3,
      personaId: PERSONA_ID,
      modelProfileId: 'mistral-nemo-12b',
      greetingIndex: 2,
    });
    expect(SessionSchema.parse(JSON.parse(response.body)).persona).toEqual({ id: PERSONA_ID, name: '예시 페르소나' });
  });

  it.each(['qwen3-8b', 'exaone-3.5-7.8b', 'mistral-nemo-12b', 'gemma3-12b', 'qwen3-4b'])('레지스트리의 chat 프로필 %s는 허용한다', async (modelProfileId) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: { ...VALID_CREATE, modelProfileId } });

    expect(response.statusCode).toBe(201);
    expect(repository.create).toHaveBeenCalledTimes(1);
  });

  it('personaId: null을 명시해도 통과한다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: { ...VALID_CREATE, personaId: null } });

    expect(response.statusCode).toBe(201);
    expect(repository.create).toHaveBeenCalledWith(LOCAL_USER_ID, expect.objectContaining({ personaId: null }));
  });

  it('application/json; charset=utf-8 Content-Type도 허용한다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json; charset=utf-8' },
      payload: JSON.stringify(VALID_CREATE),
    });

    expect(response.statusCode).toBe(201);
  });
});

describe('POST /api/sessions: 검증 (AC4)', () => {
  it.each([
    ['bge-m3(embed)'],
    ['flux2-klein-4b(image)'],
    ['nope-1(레지스트리에 없음)'],
  ])('모델 %s는 400 VALIDATION_FAILED이고 details 경로가 modelProfileId이며 저장소를 호출하지 않는다', async (label) => {
    const modelProfileId = label.slice(0, label.indexOf('('));
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: { ...VALID_CREATE, modelProfileId } });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.message).toBe('Request validation failed');
    expect(error.details).toEqual([{ path: 'modelProfileId', message: MODEL_NOT_SELECTABLE }]);
    expectUntouched(repository);
  });

  it.each([
    ['characterId 누락', {}, 'characterId'],
    ['characterVersionNo 누락', { characterId: CHARACTER_ID }, 'characterVersionNo'],
    ['characterVersionNo 0', { ...VALID_CREATE, characterVersionNo: 0 }, 'characterVersionNo'],
    ['characterVersionNo 소수', { ...VALID_CREATE, characterVersionNo: 1.5 }, 'characterVersionNo'],
    ['characterId가 UUID 아님', { ...VALID_CREATE, characterId: 'x' }, 'characterId'],
    ['personaId가 UUID 아님', { ...VALID_CREATE, personaId: 'x' }, 'personaId'],
    ['greetingIndex 음수', { ...VALID_CREATE, greetingIndex: -1 }, 'greetingIndex'],
    ['greetingIndex 21', { ...VALID_CREATE, greetingIndex: 21 }, 'greetingIndex'],
    ['greetingIndex 문자열', { ...VALID_CREATE, greetingIndex: '0' }, 'greetingIndex'],
    ['modelProfileId 빈 문자열', { ...VALID_CREATE, modelProfileId: '' }, 'modelProfileId'],
    ['modelProfileId 숫자', { ...VALID_CREATE, modelProfileId: 5 }, 'modelProfileId'],
    ['rerankMode 키', { ...VALID_CREATE, rerankMode: 'on' }, ''],
    ['ownerId 키', { ...VALID_CREATE, ownerId: randomUUID() }, ''],
    ['title 키', { ...VALID_CREATE, title: '제목' }, ''],
  ])('%s는 400 VALIDATION_FAILED이고 details 경로가 %j를 포함하며 저장소를 호출하지 않는다', async (_label, payload, path) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details?.map((detail) => detail.path)).toContain(path);
    expectUntouched(repository);
  });

  it('JSON 배열/null/문자열 본문은 400이고 깨진 JSON은 400 BAD_REQUEST이며 본문 내용이 되돌아오지 않는다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    for (const payload of ['[]', 'null', '"text"', '5']) {
      const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload });
      expect(response.statusCode, payload).toBe(400);
    }
    const broken = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: `{"characterId": "${SECRET_MARKER}` });
    expect(broken.statusCode).toBe(400);
    expect(errorBody(broken.body).code).toBe('BAD_REQUEST');
    expect(broken.body).not.toContain(SECRET_MARKER);
    expectUntouched(repository);
  });
});

describe('POST /api/sessions: 저장소 오류 매핑 (AC5, AC6)', () => {
  it('character_not_found는 404 NOT_FOUND "Character not found"다', async () => {
    const app = await createTestApp(fakeRepository({ create: () => Promise.resolve(err({ kind: 'character_not_found' })) }));

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: VALID_CREATE });

    expect(response.statusCode).toBe(404);
    expect(errorBody(response.body)).toEqual({ code: 'NOT_FOUND', message: 'Character not found' });
  });

  it('persona_not_found는 404 NOT_FOUND "Persona not found"다', async () => {
    const app = await createTestApp(fakeRepository({ create: () => Promise.resolve(err({ kind: 'persona_not_found' })) }));

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: { ...VALID_CREATE, personaId: PERSONA_ID } });

    expect(response.statusCode).toBe(404);
    expect(errorBody(response.body)).toEqual({ code: 'NOT_FOUND', message: 'Persona not found' });
  });

  it('version_conflict는 409 CONFLICT "Character version is out of date"이고 details가 없다', async () => {
    const app = await createTestApp(fakeRepository({ create: () => Promise.resolve(err({ kind: 'version_conflict' })) }));

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: VALID_CREATE });

    expect(response.statusCode).toBe(409);
    expect(errorBody(response.body)).toEqual({ code: 'CONFLICT', message: 'Character version is out of date' });
    expect(Object.keys(errorBody(response.body))).not.toContain('details');
  });

  it('greeting_out_of_range는 400 VALIDATION_FAILED이고 details 경로가 greetingIndex다', async () => {
    const app = await createTestApp(fakeRepository({ create: () => Promise.resolve(err({ kind: 'greeting_out_of_range' })) }));

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: { ...VALID_CREATE, greetingIndex: 5 } });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path: 'greetingIndex', message: '선택한 첫 인사가 이 캐릭터 버전에 없습니다.' }]);
  });

  it('저장소 예외는 500 INTERNAL이고 내부 정보가 없다', async () => {
    const app = await createTestApp(fakeRepository({ create: () => Promise.reject(new Error(`insert failed postgres://example_user:${SECRET_MARKER}@db.example:5432/app`)) }));

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: VALID_CREATE });

    expect(response.statusCode).toBe(500);
    expect(errorBody(response.body)).toEqual({ code: 'INTERNAL', message: 'Internal server error' });
    expect(response.body).not.toContain(SECRET_MARKER);
  });

  it('저장소가 계약에 어긋나는 기록(음수 greetingIndex)을 주면 500 RESPONSE_VALIDATION_FAILED다', async () => {
    const app = await createTestApp(fakeRepository({ create: () => Promise.resolve(ok(record({ greetingIndex: -1 }))) }));

    const response = await app.inject({ method: 'POST', url: '/api/sessions', headers: JSON_HEADERS, payload: VALID_CREATE });

    expect(response.statusCode).toBe(500);
    expect(errorBody(response.body).code).toBe(API_ERROR_CODES.RESPONSE_VALIDATION_FAILED);
  });
});

describe('GET /api/sessions/:id (AC15)', () => {
  it('200과 Session DTO를 돌려주고 현재 사용자와 id로 조회한다', async () => {
    const found = record({ id: sessionId, title: '예시 제목', greetingIndex: 2, persona: { id: PERSONA_ID, name: '예시 페르소나' } });
    const repository = fakeRepository({ get: () => Promise.resolve(ok(found)) });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(SessionSchema.parse(JSON.parse(response.body))).toMatchObject({ id: sessionId, title: '예시 제목', greetingIndex: 2, persona: { name: '예시 페르소나' } });
    expect(repository.get).toHaveBeenCalledWith(LOCAL_USER_ID, sessionId);
  });

  it('없거나 삭제된 대화는 404 NOT_FOUND "Session not found"다', async () => {
    const app = await createTestApp(fakeRepository({ get: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(404);
    expect(errorBody(response.body)).toEqual({ code: 'NOT_FOUND', message: 'Session not found' });
  });

  it.each(['not-a-uuid', '123', 'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz', `${randomUUID()}x`])('잘못된 id %j는 400이고 details 경로는 빈 문자열이다', async (badId) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${badId}`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details?.map((detail) => detail.path)).toEqual(['']);
    expectUntouched(repository);
  });
});

describe('PATCH /api/sessions/:id (AC16)', () => {
  it('제목을 trim해서 저장소에 넘기고 200 Session DTO를 돌려준다', async () => {
    const repository = fakeRepository({ update: () => Promise.resolve(ok(record({ id: sessionId, title: '새 제목' }))) });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload: { title: '  새 제목  ' } });

    expect(response.statusCode).toBe(200);
    expect(SessionSchema.parse(JSON.parse(response.body)).title).toBe('새 제목');
    expect(repository.update).toHaveBeenCalledWith(LOCAL_USER_ID, sessionId, { title: '새 제목', modelProfileId: undefined });
  });

  it('빈 제목(기본 제목으로 되돌리기)과 공백뿐인 제목은 허용하고 빈 문자열로 넘긴다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    for (const title of ['', '   ']) {
      const response = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload: { title } });
      expect(response.statusCode, JSON.stringify(title)).toBe(200);
    }
    expect(repository.update).toHaveBeenNthCalledWith(1, LOCAL_USER_ID, sessionId, { title: '', modelProfileId: undefined });
    expect(repository.update).toHaveBeenNthCalledWith(2, LOCAL_USER_ID, sessionId, { title: '', modelProfileId: undefined });
  });

  it('제목 80자는 허용하고 81자는 "제목은 80자 이하로 입력하세요."로 거부한다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const ok80 = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload: { title: '가'.repeat(80) } });
    const over = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload: { title: '가'.repeat(81) } });

    expect(ok80.statusCode).toBe(200);
    expect(over.statusCode).toBe(400);
    expect(errorBody(over.body).details).toEqual([{ path: 'title', message: '제목은 80자 이하로 입력하세요.' }]);
    expect(repository.update).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['NUL', JSON.stringify({ title: 'a\u0000b' })],
    ['짝 없는 서로게이트', '{"title":"a\\ud800b"}'],
  ])('제목의 %s는 400 "사용할 수 없는 문자가 포함되어 있습니다."이고 저장소를 호출하지 않는다', async (_label, payload) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details).toEqual([{ path: 'title', message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
    expectUntouched(repository);
  });

  it('modelProfileId는 레지스트리 규칙(chat + chat 용도)으로 검증하고 허용된 값만 저장소에 넘긴다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const accepted = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload: { modelProfileId: 'mistral-nemo-12b' } });

    expect(accepted.statusCode).toBe(200);
    expect(repository.update).toHaveBeenCalledWith(LOCAL_USER_ID, sessionId, { title: undefined, modelProfileId: 'mistral-nemo-12b' });
  });

  it.each(['bge-m3', 'flux2-klein-4b', 'nope-1'])('모델 %s는 400 details 경로 modelProfileId이고 저장소를 호출하지 않는다', async (modelProfileId) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload: { modelProfileId } });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details).toEqual([{ path: 'modelProfileId', message: MODEL_NOT_SELECTABLE }]);
    expectUntouched(repository);
  });

  it('빈 객체는 400 "변경할 항목이 없습니다."다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload: {} });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details).toEqual([{ path: '', message: '변경할 항목이 없습니다.' }]);
    expectUntouched(repository);
  });

  it.each([
    ['personaId', { title: 't', personaId: PERSONA_ID }],
    ['rerankMode', { title: 't', rerankMode: 'on' }],
    ['characterId', { characterId: CHARACTER_ID }],
    ['greetingIndex', { greetingIndex: 1 }],
    ['lastActiveAt', { lastActiveAt: '2026-01-01T00:00:00.000Z' }],
  ])('허용되지 않은 키 %s는 400이고 details 경로는 빈 문자열이다', async (_label, payload) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details?.map((detail) => detail.path)).toContain('');
    expectUntouched(repository);
  });

  it('없거나 삭제된 대화는 404 "Session not found"다', async () => {
    const app = await createTestApp(fakeRepository({ update: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await app.inject({ method: 'PATCH', url: `/api/sessions/${sessionId}`, headers: JSON_HEADERS, payload: { title: 't' } });

    expect(response.statusCode).toBe(404);
    expect(errorBody(response.body)).toEqual({ code: 'NOT_FOUND', message: 'Session not found' });
  });

  it('잘못된 id는 400이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: '/api/sessions/not-a-uuid', headers: JSON_HEADERS, payload: { title: 't' } });

    expect(response.statusCode).toBe(400);
    expectUntouched(repository);
  });
});

describe('DELETE /api/sessions/:id (AC17)', () => {
  it('본문과 Content-Type 없이 호출하면 204이고 응답 본문이 비어 있다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'DELETE', url: `/api/sessions/${sessionId}`, headers: BODYLESS_HEADERS });

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect(repository.remove).toHaveBeenCalledWith(LOCAL_USER_ID, sessionId);
  });

  it('Origin 대신 Sec-Fetch-Site: same-origin만 있어도 204다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'DELETE', url: `/api/sessions/${sessionId}`, headers: { host: HOST, 'sec-fetch-site': 'same-origin' } });

    expect(response.statusCode).toBe(204);
  });

  it('없거나 이미 삭제된 대화는 404 "Session not found"다 (두 번째 삭제)', async () => {
    const app = await createTestApp(fakeRepository({ remove: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await app.inject({ method: 'DELETE', url: `/api/sessions/${sessionId}`, headers: BODYLESS_HEADERS });

    expect(response.statusCode).toBe(404);
    expect(errorBody(response.body)).toEqual({ code: 'NOT_FOUND', message: 'Session not found' });
  });

  it('잘못된 id는 400이고 저장소를 호출하지 않는다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'DELETE', url: '/api/sessions/not-a-uuid', headers: BODYLESS_HEADERS });

    expect(response.statusCode).toBe(400);
    expectUntouched(repository);
  });

  it('저장소 예외는 500 INTERNAL이다', async () => {
    const app = await createTestApp(fakeRepository({ remove: () => Promise.reject(new Error(SECRET_MARKER)) }));

    const response = await app.inject({ method: 'DELETE', url: `/api/sessions/${sessionId}`, headers: BODYLESS_HEADERS });

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain(SECRET_MARKER);
  });
});

describe('GET /api/sessions/:id/messages (AC21, I6 AC18)', () => {
  it('활성 경로의 한 페이지를 DTO로 바꿔 돌려준다 (원문 그대로, Date는 ISO 문자열, finishReason/errorCode, nextBefore)', async () => {
    const root = messageRecord();
    const reply = messageRecord({ parentId: root.id, role: 'user', content: '<b>안녕</b>', editedAt: LAST_ACTIVE_AT, modelProfileId: ModelProfileIdSchema.parse('qwen3-8b') });
    const answer = messageRecord({ parentId: reply.id, status: 'complete', finishReason: 'length', content: '응답' });
    const failed = messageRecord({ parentId: answer.id, status: 'failed', errorCode: 'timeout', content: '부분' });
    const repository = fakeRepository({ listActivePath: () => Promise.resolve(page([root, reply, answer, failed], root.id)) });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/messages`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(200);
    const body = SessionMessageListResponseSchema.parse(JSON.parse(response.body));
    expect(body.nextBefore).toBe(root.id);
    expect(body.items).toEqual([
      {
        id: root.id,
        parentId: null,
        role: 'assistant',
        content: '{{char}}: 안녕, {{user}}',
        status: 'complete',
        modelProfileId: null,
        finishReason: null,
        errorCode: null,
        createdAt: '2026-01-02T03:04:05.678Z',
        editedAt: null,
      },
      {
        id: reply.id,
        parentId: root.id,
        role: 'user',
        content: '<b>안녕</b>',
        status: 'complete',
        modelProfileId: 'qwen3-8b',
        finishReason: null,
        errorCode: null,
        createdAt: '2026-01-02T03:04:05.678Z',
        editedAt: '2026-01-03T04:05:06.789Z',
      },
      expect.objectContaining({ id: answer.id, finishReason: 'length', errorCode: null }),
      expect.objectContaining({ id: failed.id, status: 'failed', finishReason: null, errorCode: 'timeout', content: '부분' }),
    ]);
    // 응답 본문에 nextBefore와 두 필드가 항상 실린다 (기본값 보정이 아니라 서버가 보낸다)
    const raw: unknown = JSON.parse(response.body);
    expect(raw).toHaveProperty('nextBefore', root.id);
    expect(raw).toHaveProperty('items.0.finishReason', null);
    expect(raw).toHaveProperty('items.0.errorCode', null);
    // 컨텍스트 빌더용 읽기 경로는 이 엔드포인트가 쓰지 않는다
    expect(repository.getChatContextSource).not.toHaveBeenCalled();
  });

  it('쿼리가 없으면 저장소에 limit 50(기본), before 없음으로 호출한다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/messages`, headers: GET_HEADERS });

    expect(repository.listActivePath).toHaveBeenCalledWith(LOCAL_USER_ID, sessionId, { before: undefined, limit: 50 });
  });

  it('?limit=와 ?before=를 숫자와 ID로 저장소에 넘긴다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);
    const before = newMessageId();

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/messages?before=${before}&limit=7`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(repository.listActivePath).toHaveBeenCalledWith(LOCAL_USER_ID, sessionId, { before, limit: 7 });
  });

  it.each([
    ['limit=1', 1],
    ['limit=200', 200],
  ])('경계값 ?%s는 통과한다', async (query, expected) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/messages?${query}`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(repository.listActivePath).toHaveBeenCalledWith(LOCAL_USER_ID, sessionId, { before: undefined, limit: expected });
  });

  it('메시지가 없으면 200 { items: [], nextBefore: null }이다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/messages`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ items: [], nextBefore: null });
  });

  it.each([
    ['before=2026-01-01', 'before'],
    ['before=', 'before'],
    ['before=not-a-uuid', 'before'],
    ['limit=0', 'limit'],
    ['limit=201', 'limit'],
    ['limit=1e1', 'limit'],
    ['limit=%205', 'limit'],
    ['limit=abc', 'limit'],
    ['limit=1&limit=2', 'limit'],
    ['after=x', ''],
    ['cursor=x', ''],
  ])('잘못된 쿼리 ?%s는 400 VALIDATION_FAILED(path %j)이고 저장소를 호출하지 않는다', async (query, path) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/messages?${query}`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(errorBody(response.body).details?.map((detail) => detail.path)).toContain(path);
    expectUntouched(repository);
  });

  it('활성 경로 밖의 before는 400 VALIDATION_FAILED이고 details 경로는 before, 한국어 메시지다', async () => {
    const app = await createTestApp(fakeRepository({ listActivePath: () => Promise.resolve(err({ kind: 'before_not_on_path' })) }));

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/messages?before=${newMessageId()}`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path: 'before', message: '이 대화의 메시지 목록에 없는 메시지입니다.' }]);
  });

  it('없거나 삭제된 대화는 404 "Session not found"다', async () => {
    const app = await createTestApp(fakeRepository({ listActivePath: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/messages`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(404);
    expect(errorBody(response.body)).toEqual({ code: 'NOT_FOUND', message: 'Session not found' });
  });

  it('잘못된 id는 400이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: '/api/sessions/not-a-uuid/messages', headers: GET_HEADERS });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details?.map((detail) => detail.path)).toEqual(['']);
    expectUntouched(repository);
  });

  it('저장소 예외는 500 INTERNAL이고 내부 메시지를 싣지 않는다', async () => {
    const app = await createTestApp(fakeRepository({ listActivePath: () => Promise.reject(new Error(SECRET_MARKER)) }));

    const response = await app.inject({ method: 'GET', url: `/api/sessions/${sessionId}/messages`, headers: GET_HEADERS });

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain(SECRET_MARKER);
  });
});

describe('Host 허용 목록과 mutation guard (AC18)', () => {
  const MUTATIONS = [
    ['POST', '/api/sessions', VALID_CREATE],
    ['PATCH', `/api/sessions/${sessionId}`, { title: 't' }],
    ['DELETE', `/api/sessions/${sessionId}`, undefined],
  ] as const;

  it.each(MUTATIONS)('%s %s: Origin: http://evil.example은 403 FORBIDDEN이고 저장소를 호출하지 않는다', async (method, url, payload) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({
      method,
      url,
      headers: { host: HOST, origin: EVIL_ORIGIN, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload }),
    });

    expect(response.statusCode).toBe(403);
    expect(errorBody(response.body)).toEqual({ code: 'FORBIDDEN', message: 'Cross-site request rejected' });
    expectUntouched(repository);
  });

  it.each(MUTATIONS)('%s %s: Origin과 Sec-Fetch-Site가 모두 없으면 403이고 저장소를 호출하지 않는다', async (method, url, payload) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({
      method,
      url,
      headers: { host: HOST, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload }),
    });

    expect(response.statusCode).toBe(403);
    expectUntouched(repository);
  });

  it.each([
    ['POST', '/api/sessions'],
    ['PATCH', `/api/sessions/${sessionId}`],
  ] as const)('%s %s: text/plain, x-www-form-urlencoded 본문은 415 UNSUPPORTED_MEDIA_TYPE이고 저장소를 호출하지 않는다', async (method, url) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded']) {
      const response = await app.inject({ method, url, headers: { host: HOST, origin: ORIGIN, 'content-type': contentType }, payload: 'title=example' });
      expect(response.statusCode, contentType).toBe(415);
      expect(errorBody(response.body)).toEqual({ code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' });
    }
    expectUntouched(repository);
  });

  it.each([
    ['GET', '/api/sessions'],
    ['GET', `/api/sessions/${sessionId}`],
    ['GET', `/api/sessions/${sessionId}/messages`],
    ['POST', '/api/sessions'],
    ['PATCH', `/api/sessions/${sessionId}`],
    ['DELETE', `/api/sessions/${sessionId}`],
  ] as const)('%s %s: 허용되지 않은 Host는 421 MISDIRECTED_REQUEST이고 저장소를 호출하지 않는다', async (method, url) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const hasBody = method === 'POST' || method === 'PATCH';
    const response = await app.inject({
      method,
      url,
      headers: { host: 'evil.example', origin: ORIGIN, ...(hasBody ? { 'content-type': 'application/json' } : {}) },
      ...(hasBody ? { payload: '{}' } : {}),
    });

    expect(response.statusCode).toBe(421);
    expect(errorBody(response.body)).toEqual({ code: 'MISDIRECTED_REQUEST', message: 'Request host is not allowed' });
    expectUntouched(repository);
  });

  it('DELETE는 Content-Type 없이도 204이고, GET은 Origin이 없어도 200이다', async () => {
    const app = await createTestApp(fakeRepository());

    const deleted = await app.inject({ method: 'DELETE', url: `/api/sessions/${sessionId}`, headers: BODYLESS_HEADERS });
    const listed = await app.inject({ method: 'GET', url: '/api/sessions', headers: GET_HEADERS });

    expect(deleted.statusCode).toBe(204);
    expect(listed.statusCode).toBe(200);
  });
});
