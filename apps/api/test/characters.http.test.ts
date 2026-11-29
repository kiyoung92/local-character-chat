import { randomUUID } from 'node:crypto';

import type { NestApplicationOptions } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import {
  API_ERROR_CODES,
  ApiErrorSchema,
  CharacterIdSchema,
  CharacterListResponseSchema,
  CharacterSchema,
  CharacterTokenEstimateSchema,
  CharacterVersionIdSchema,
  err,
  LOCAL_USER_ID,
  ok,
} from '@lcc/shared';
import type { CharacterId } from '@lcc/shared';
import type { CharacterRecord, CharacterRepository, CharacterSummaryRecord } from '@lcc/db';
import type { TokenEstimator } from '@lcc/adapters';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { API_BODY_LIMIT_BYTES, API_GLOBAL_PREFIX, createApiFastifyAdapter } from '../src/app.factory.js';
import { AppModule } from '../src/app.module.js';
import { registerMutationGuard } from '../src/common/mutation-guard.js';
import { CHARACTER_REPOSITORY } from '../src/characters/characters.service.js';
import { TOKEN_ESTIMATOR } from '../src/tokenizer/token-estimator.module.js';
import { buildRuntimeConfig, silentLogger } from './support.js';

// /api/characters 컨트롤러 + 서비스 + 파이프 + 필터 + mutation guard + 본문 상한을 가짜 저장소/추정기로 검증한다 (DB 없음).
// AC1~AC4, AC6~AC8, AC11, AC12, T1, T6, Body

const APP_OPTIONS: Readonly<Pick<NestApplicationOptions, 'logger'>> = { logger: false };
const ORIGIN = 'http://127.0.0.1:3000';
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' } as const;
const SECRET_MARKER = 'example-internal-marker';
const DISALLOWED = '사용할 수 없는 문자가 포함되어 있습니다.';

const ID: CharacterId = CharacterIdSchema.parse(randomUUID());

function record(overrides: Partial<CharacterRecord> = {}): CharacterRecord {
  return {
    id: ID,
    name: '예시 캐릭터',
    sessionCount: 0,
    createdAt: new Date('2026-01-02T03:04:05.678Z'),
    updatedAt: new Date('2026-01-02T03:04:06.789Z'),
    currentVersion: {
      id: CharacterVersionIdSchema.parse(randomUUID()),
      versionNo: 1,
      lang: 'ko',
      description: '',
      personality: '',
      scenario: '',
      greeting: '',
      alternateGreetings: [],
      exampleDialogs: [],
      systemPrompt: '',
      postHistoryInstructions: '',
      createdAt: new Date('2026-01-02T03:04:05.678Z'),
    },
    ...overrides,
  };
}

function summary(overrides: Partial<CharacterSummaryRecord> = {}): CharacterSummaryRecord {
  return {
    id: ID,
    name: '예시 캐릭터',
    descriptionPreview: '예시 설명',
    lang: 'ko',
    versionNo: 1,
    updatedAt: new Date('2026-01-02T03:04:06.789Z'),
    ...overrides,
  };
}

interface FakeRepository extends CharacterRepository {
  readonly list: ReturnType<typeof vi.fn<CharacterRepository['list']>>;
  readonly get: ReturnType<typeof vi.fn<CharacterRepository['get']>>;
  readonly create: ReturnType<typeof vi.fn<CharacterRepository['create']>>;
  readonly rename: ReturnType<typeof vi.fn<CharacterRepository['rename']>>;
  readonly publishVersion: ReturnType<typeof vi.fn<CharacterRepository['publishVersion']>>;
  readonly remove: ReturnType<typeof vi.fn<CharacterRepository['remove']>>;
}

function fakeRepository(overrides: Partial<CharacterRepository> = {}): FakeRepository {
  return {
    list: vi.fn<CharacterRepository['list']>(overrides.list ?? (() => Promise.resolve([]))),
    get: vi.fn<CharacterRepository['get']>(overrides.get ?? (() => Promise.resolve(ok(record())))),
    create: vi.fn<CharacterRepository['create']>(overrides.create ?? (() => Promise.resolve(record()))),
    rename: vi.fn<CharacterRepository['rename']>(overrides.rename ?? (() => Promise.resolve(ok(record())))),
    publishVersion: vi.fn<CharacterRepository['publishVersion']>(overrides.publishVersion ?? (() => Promise.resolve(ok(record())))),
    remove: vi.fn<CharacterRepository['remove']>(overrides.remove ?? (() => Promise.resolve(ok(undefined)))),
  };
}

function assertNoRepositoryCalls(repository: FakeRepository): void {
  for (const method of [repository.list, repository.get, repository.create, repository.rename, repository.publishVersion, repository.remove]) {
    expect(method).not.toHaveBeenCalled();
  }
}

const apps: NestFastifyApplication[] = [];

async function createTestApp(repository: CharacterRepository, estimator?: TokenEstimator): Promise<NestFastifyApplication> {
  const config = await buildRuntimeConfig();
  const builder = Test.createTestingModule({ imports: [AppModule.forRoot(config)] })
    .overrideProvider(CHARACTER_REPOSITORY)
    .useValue(repository);
  const moduleRef = await (estimator === undefined ? builder : builder.overrideProvider(TOKEN_ESTIMATOR).useValue(estimator)).compile();
  // 운영과 같은 Fastify 설정(본문 상한 4 MiB)을 쓴다
  const app = moduleRef.createNestApplication<NestFastifyApplication>(createApiFastifyAdapter(), APP_OPTIONS);
  // createApp과 같은 순서: 가드 -> 전역 접두사
  registerMutationGuard(app.getHttpAdapter().getInstance(), config.env.allowedHosts, silentLogger());
  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function errorBody(raw: string) {
  return ApiErrorSchema.parse(JSON.parse(raw)).error;
}

function post(app: NestFastifyApplication, url: string, payload: object) {
  return app.inject({ method: 'POST', url, headers: JSON_HEADERS, payload });
}

// 객체에서 키 하나를 뺀 사본
function without(source: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([name]) => name !== key));
}

// 모든 필드가 한도인 가장 큰 유효 생성 본문
interface WorstCaseBody {
  readonly name: string;
  readonly description: string;
  readonly personality: string;
  readonly scenario: string;
  readonly greeting: string;
  readonly alternateGreetings: readonly string[];
  readonly exampleDialogs: readonly string[];
  readonly systemPrompt: string;
  readonly postHistoryInstructions: string;
  readonly lang: string;
}

function worstCaseBody(): WorstCaseBody {
  return {
    name: 'n'.repeat(80),
    description: 'd'.repeat(20_000),
    personality: 'p'.repeat(10_000),
    scenario: 's'.repeat(10_000),
    greeting: 'g'.repeat(10_000),
    alternateGreetings: Array.from({ length: 20 }, () => 'a'.repeat(10_000)),
    exampleDialogs: Array.from({ length: 30 }, () => 'e'.repeat(10_000)),
    systemPrompt: 'y'.repeat(10_000),
    postHistoryInstructions: 'h'.repeat(5_000),
    lang: 'ja',
  };
}

// JSON 문자열의 모든 문자를 \uXXXX로 이스케이프한 가장 큰 직렬화 (글자당 6바이트)
function escapeEveryChar(value: string): string {
  let out = '';
  for (const char of value) {
    out += `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`;
  }
  return out;
}

describe('GET /api/characters (AC14)', () => {
  it('빈 목록이면 200 { items: [] }이다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'GET', url: '/api/characters' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(JSON.parse(response.body)).toEqual({ items: [] });
  });

  it('저장소 기록을 요약 DTO로 바꾸고(Date는 ISO 문자열) 현재 사용자로 조회한다', async () => {
    const repository = fakeRepository({ list: () => Promise.resolve([summary({ name: '첫째', lang: 'ja', versionNo: 3 }), summary({ name: '둘째' })]) });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: '/api/characters' });

    expect(response.statusCode).toBe(200);
    const body = CharacterListResponseSchema.parse(JSON.parse(response.body));
    expect(body.items.map((item) => item.name)).toEqual(['첫째', '둘째']);
    expect(body.items[0]).toEqual({
      id: ID,
      name: '첫째',
      descriptionPreview: '예시 설명',
      lang: 'ja',
      versionNo: 3,
      updatedAt: '2026-01-02T03:04:06.789Z',
    });
    expect(repository.list).toHaveBeenCalledWith(LOCAL_USER_ID);
  });

  it('GET은 교차 출처 헤더가 있어도 mutation guard에 막히지 않는다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'GET', url: '/api/characters', headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' } });

    expect(response.statusCode).toBe(200);
  });

  it('저장소가 계약에 어긋나는 요약(versionNo 0)을 주면 500 RESPONSE_VALIDATION_FAILED다', async () => {
    const app = await createTestApp(fakeRepository({ list: () => Promise.resolve([summary({ versionNo: 0 })]) }));

    const response = await app.inject({ method: 'GET', url: '/api/characters' });

    expect(response.statusCode).toBe(500);
    expect(errorBody(response.body).code).toBe('RESPONSE_VALIDATION_FAILED');
  });
});

describe('POST /api/characters (AC1, AC11)', () => {
  it('이름만 보내면 201과 Character DTO를 돌려주고 기본값을 채워 저장소에 넘긴다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await post(app, '/api/characters', { name: '  새 캐릭터  ' });

    expect(response.statusCode).toBe(201);
    const character = CharacterSchema.parse(JSON.parse(response.body));
    expect(character).toMatchObject({ id: ID, sessionCount: 0 });
    expect(character.currentVersion.versionNo).toBe(1);
    expect(repository.create).toHaveBeenCalledTimes(1);
    expect(repository.create).toHaveBeenCalledWith(LOCAL_USER_ID, {
      name: '새 캐릭터',
      content: {
        description: '',
        personality: '',
        scenario: '',
        greeting: '',
        alternateGreetings: [],
        exampleDialogs: [],
        systemPrompt: '',
        postHistoryInstructions: '',
        lang: 'ko',
      },
    });
  });

  it('모든 필드를 보내면 이름과 내용을 분리해 저장소에 넘긴다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);
    const body = {
      name: '예시',
      description: '설명',
      personality: '성격',
      scenario: '시나리오',
      greeting: '인사',
      alternateGreetings: ['대체 1'],
      exampleDialogs: ['{{user}}: 안녕\n{{char}}: 반가워요'],
      systemPrompt: '시스템',
      postHistoryInstructions: '지시',
      lang: 'en',
    };

    const response = await post(app, '/api/characters', body);

    expect(response.statusCode).toBe(201);
    const { name, ...content } = body;
    expect(repository.create).toHaveBeenCalledWith(LOCAL_USER_ID, { name, content });
  });

  it('응답에는 promptHash, creatorNotes, sourceCard, visibility가 없다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await post(app, '/api/characters', { name: 'a' });

    const body: unknown = JSON.parse(response.body);
    const serialized = JSON.stringify(body);
    for (const key of ['promptHash', 'prompt_hash', 'creatorNotes', 'sourceCard', 'visibility', 'ownerId', 'deletedAt']) {
      expect(serialized).not.toContain(key);
    }
  });

  it.each([
    ['빈 이름', { name: '' }, 'name', '이름을 입력하세요.'],
    ['공백 이름', { name: '   ' }, 'name', '이름을 입력하세요.'],
    ['이름 누락', {}, 'name', undefined],
    ['81자 이름', { name: 'a'.repeat(81) }, 'name', '이름은 80자 이하로 입력하세요.'],
    ['허용되지 않는 lang', { name: 'a', lang: 'fr' }, 'lang', '언어는 한국어, English, 日本語 중에서 선택하세요.'],
    ['20001자 설명', { name: 'a', description: 'x'.repeat(20_001) }, 'description', '설명은 20000자 이하로 입력하세요.'],
    ['10001자 성격', { name: 'a', personality: 'x'.repeat(10_001) }, 'personality', '성격은 10000자 이하로 입력하세요.'],
    ['5001자 대화 기록 뒤 지시', { name: 'a', postHistoryInstructions: 'x'.repeat(5_001) }, 'postHistoryInstructions', '대화 기록 뒤 지시는 5000자 이하로 입력하세요.'],
    ['21개 대체 인사', { name: 'a', alternateGreetings: Array.from({ length: 21 }, (_u, i) => `인사 ${String(i)}`) }, 'alternateGreetings', '대체 인사는 최대 20개까지 추가할 수 있습니다.'],
    ['31개 예시 대화', { name: 'a', exampleDialogs: Array.from({ length: 31 }, (_u, i) => `대화 ${String(i)}`) }, 'exampleDialogs', '예시 대화는 최대 30개까지 추가할 수 있습니다.'],
    ['공백만 있는 대체 인사 항목', { name: 'a', alternateGreetings: ['가', '나', '  '] }, 'alternateGreetings.2', '내용을 입력하거나 이 항목을 삭제하세요.'],
    ['공백만 있는 예시 대화 항목', { name: 'a', exampleDialogs: [''] }, 'exampleDialogs.0', '내용을 입력하거나 이 항목을 삭제하세요.'],
    ['문자열이 아닌 설명', { name: 'a', description: 5 }, 'description', '설명은 문자열이어야 합니다.'],
  ])('%s는 400 VALIDATION_FAILED이고 경로 %j 오류를 담으며 저장소를 호출하지 않는다', async (_label, payload, path, message) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await post(app, '/api/characters', payload);

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details?.map((detail) => detail.path)).toContain(path);
    if (message !== undefined) {
      expect(error.details).toContainEqual({ path, message });
    }
    assertNoRepositoryCalls(repository);
  });

  it.each([
    ['이름에 NUL', { name: 'a\u0000b' }, 'name'],
    ['설명에 NUL', { name: 'a', description: 'a\u0000' }, 'description'],
    ['시스템 프롬프트에 NUL', { name: 'a', systemPrompt: '\u0000' }, 'systemPrompt'],
    ['대체 인사 항목에 NUL', { name: 'a', alternateGreetings: ['ok', 'b\u0000'] }, 'alternateGreetings.1'],
    ['예시 대화 항목에 NUL', { name: 'a', exampleDialogs: ['\u0000'] }, 'exampleDialogs.0'],
  ])('%s는 400이고 "사용할 수 없는 문자가 포함되어 있습니다."다 (500이 아니다)', async (_label, payload, path) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await post(app, '/api/characters', payload);

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details).toContainEqual({ path, message: DISALLOWED });
    assertNoRepositoryCalls(repository);
  });

  it.each([
    ['이름', '{"name":"a\\ud800"}', 'name'],
    ['설명', '{"name":"a","description":"x\\udc00y"}', 'description'],
    ['대체 인사 항목', '{"name":"a","alternateGreetings":["ok","\\ud83d"]}', 'alternateGreetings.1'],
  ])('%s에 짝 없는 서로게이트(JSON \\u 이스케이프)가 있으면 400이다', async (_label, rawJson, path) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/characters', headers: JSON_HEADERS, payload: rawJson });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details).toContainEqual({ path, message: DISALLOWED });
    assertNoRepositoryCalls(repository);
  });

  it.each(['creatorNotes', 'sourceCard', 'tags', 'visibility', 'avatar', 'currentVersionId', 'promptHash', 'ownerId'])(
    '알 수 없는 키 %s는 400이고 details 경로는 빈 문자열이다',
    async (key) => {
      const repository = fakeRepository();
      const app = await createTestApp(repository);

      const response = await post(app, '/api/characters', { name: 'a', [key]: 'x' });

      expect(response.statusCode).toBe(400);
      const error = errorBody(response.body);
      expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
      expect(error.details?.map((detail) => detail.path)).toEqual(['']);
      assertNoRepositoryCalls(repository);
    },
  );

  it('JSON 배열이나 null 본문은 400이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    for (const payload of ['[]', 'null', '"text"']) {
      const response = await app.inject({ method: 'POST', url: '/api/characters', headers: JSON_HEADERS, payload });
      expect(response.statusCode, payload).toBe(400);
    }
    assertNoRepositoryCalls(repository);
  });

  it('깨진 JSON은 400 BAD_REQUEST이고 보낸 내용이 응답에 되돌아오지 않는다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'POST', url: '/api/characters', headers: JSON_HEADERS, payload: `{"name": "${SECRET_MARKER}` });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).code).toBe('BAD_REQUEST');
    expect(response.body).not.toContain(SECRET_MARKER);
  });

  it('저장소가 예상 못한 오류를 던지면 500 INTERNAL이고 내부 정보가 응답에 없다', async () => {
    const app = await createTestApp(
      fakeRepository({ create: () => Promise.reject(new Error(`insert failed postgres://example_user:${SECRET_MARKER}@db.example/app`)) }),
    );

    const response = await post(app, '/api/characters', { name: 'a' });

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
    expect(response.body).not.toContain(SECRET_MARKER);
  });
});

describe('GET /api/characters/:id (AC10)', () => {
  it('200과 Character DTO를 돌려주고 현재 사용자로 조회한다', async () => {
    const repository = fakeRepository({
      get: () => Promise.resolve(ok(record({ sessionCount: 4, name: '조회 대상' }))),
    });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/characters/${ID}` });

    expect(response.statusCode).toBe(200);
    expect(CharacterSchema.parse(JSON.parse(response.body))).toMatchObject({ id: ID, name: '조회 대상', sessionCount: 4 });
    expect(repository.get).toHaveBeenCalledWith(LOCAL_USER_ID, ID);
  });

  it('버전 필드를 DTO로 옮긴다 (Date는 ISO, 목록은 복사)', async () => {
    const base = record();
    const repository = fakeRepository({
      get: () =>
        Promise.resolve(
          ok(
            record({
              currentVersion: { ...base.currentVersion, versionNo: 7, lang: 'ja', alternateGreetings: ['a', 'b'], exampleDialogs: ['c'], greeting: '인사' },
            }),
          ),
        ),
    });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/characters/${ID}` });

    const character = CharacterSchema.parse(JSON.parse(response.body));
    expect(character.currentVersion).toMatchObject({
      versionNo: 7,
      lang: 'ja',
      alternateGreetings: ['a', 'b'],
      exampleDialogs: ['c'],
      greeting: '인사',
      createdAt: '2026-01-02T03:04:05.678Z',
    });
  });

  it('없거나 삭제된 id는 404 NOT_FOUND "Character not found"다', async () => {
    const app = await createTestApp(fakeRepository({ get: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await app.inject({ method: 'GET', url: `/api/characters/${ID}` });

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'NOT_FOUND', message: 'Character not found' } });
  });

  it.each(['not-a-uuid', '123', 'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz', `${randomUUID()}x`])('잘못된 id %j는 400이고 details 경로는 빈 문자열이며 저장소를 호출하지 않는다', async (badId) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: `/api/characters/${badId}` });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details?.map((detail) => detail.path)).toEqual(['']);
    assertNoRepositoryCalls(repository);
  });

  it('저장소가 계약에 어긋나는 기록(음수 sessionCount)을 주면 500 RESPONSE_VALIDATION_FAILED다', async () => {
    const app = await createTestApp(fakeRepository({ get: () => Promise.resolve(ok(record({ sessionCount: -1 }))) }));

    const response = await app.inject({ method: 'GET', url: `/api/characters/${ID}` });

    expect(response.statusCode).toBe(500);
    expect(errorBody(response.body).code).toBe('RESPONSE_VALIDATION_FAILED');
  });
});

describe('PATCH /api/characters/:id (AC7)', () => {
  it('이름만 바꾼다: 200과 Character DTO, trim된 이름으로 rename 호출 (버전 발행 없음)', async () => {
    const repository = fakeRepository({ rename: () => Promise.resolve(ok(record({ name: '새 이름' }))) });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/characters/${ID}`, headers: JSON_HEADERS, payload: { name: '  새 이름  ' } });

    expect(response.statusCode).toBe(200);
    expect(CharacterSchema.parse(JSON.parse(response.body))).toMatchObject({ id: ID, name: '새 이름' });
    expect(repository.rename).toHaveBeenCalledWith(LOCAL_USER_ID, ID, '새 이름');
    expect(repository.publishVersion).not.toHaveBeenCalled();
  });

  it('빈 객체는 400 "변경할 항목이 없습니다."다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/characters/${ID}`, headers: JSON_HEADERS, payload: {} });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details).toEqual([{ path: '', message: '변경할 항목이 없습니다.' }]);
    assertNoRepositoryCalls(repository);
  });

  it.each(['description', 'personality', 'scenario', 'greeting', 'alternateGreetings', 'exampleDialogs', 'systemPrompt', 'postHistoryInstructions', 'lang', 'baseVersionNo', 'visibility'])(
    '버전 필드 %s를 PATCH로 보내면 400 알 수 없는 키다',
    async (key) => {
      const repository = fakeRepository();
      const app = await createTestApp(repository);

      const response = await app.inject({ method: 'PATCH', url: `/api/characters/${ID}`, headers: JSON_HEADERS, payload: { name: 'a', [key]: 'x' } });

      expect(response.statusCode).toBe(400);
      expect(errorBody(response.body).details?.map((detail) => detail.path)).toEqual(['']);
      assertNoRepositoryCalls(repository);
    },
  );

  it.each([
    ['빈 이름', { name: '' }],
    ['81자 이름', { name: 'a'.repeat(81) }],
    ['NUL 이름', { name: 'a\u0000' }],
  ])('%s는 400이다', async (_label, payload) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/characters/${ID}`, headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details?.map((detail) => detail.path)).toContain('name');
    assertNoRepositoryCalls(repository);
  });

  it('없거나 삭제된 id는 404 NOT_FOUND다', async () => {
    const app = await createTestApp(fakeRepository({ rename: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await app.inject({ method: 'PATCH', url: `/api/characters/${ID}`, headers: JSON_HEADERS, payload: { name: 'a' } });

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'NOT_FOUND', message: 'Character not found' } });
  });

  it('잘못된 id는 400이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: '/api/characters/not-a-uuid', headers: JSON_HEADERS, payload: { name: 'a' } });

    expect(response.statusCode).toBe(400);
    assertNoRepositoryCalls(repository);
  });
});

describe('DELETE /api/characters/:id (AC8)', () => {
  it('본문과 Content-Type 없이 호출하면 204이고 응답 본문이 비어 있다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'DELETE', url: `/api/characters/${ID}`, headers: { origin: ORIGIN } });

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect(repository.remove).toHaveBeenCalledWith(LOCAL_USER_ID, ID);
  });

  it('Origin 대신 Sec-Fetch-Site: same-origin만 있어도 204다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'DELETE', url: `/api/characters/${ID}`, headers: { 'sec-fetch-site': 'same-origin' } });

    expect(response.statusCode).toBe(204);
  });

  it('없거나 이미 삭제된 id는 404 NOT_FOUND다', async () => {
    const app = await createTestApp(fakeRepository({ remove: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await app.inject({ method: 'DELETE', url: `/api/characters/${ID}`, headers: { origin: ORIGIN } });

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'NOT_FOUND', message: 'Character not found' } });
  });

  it('잘못된 id는 400이고 저장소를 호출하지 않는다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'DELETE', url: '/api/characters/not-a-uuid', headers: { origin: ORIGIN } });

    expect(response.statusCode).toBe(400);
    assertNoRepositoryCalls(repository);
  });

  it('저장소 예외는 500 INTERNAL이다', async () => {
    const app = await createTestApp(fakeRepository({ remove: () => Promise.reject(new Error(SECRET_MARKER)) }));

    const response = await app.inject({ method: 'DELETE', url: `/api/characters/${ID}`, headers: { origin: ORIGIN } });

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain(SECRET_MARKER);
  });
});

describe('POST /api/characters/:id/versions (AC3, AC4, AC6)', () => {
  const content = {
    description: '새 설명',
    personality: '새 성격',
    scenario: '새 시나리오',
    greeting: '새 인사',
    alternateGreetings: ['대체'],
    exampleDialogs: ['{{user}}: 안녕'],
    systemPrompt: '새 시스템',
    postHistoryInstructions: '새 지시',
    lang: 'ja',
  };

  it('201과 Character DTO(새 versionNo)를 돌려주고 기준 번호와 내용을 분리해 저장소에 넘긴다', async () => {
    const base = record();
    const repository = fakeRepository({
      publishVersion: () => Promise.resolve(ok(record({ currentVersion: { ...base.currentVersion, versionNo: 4, lang: 'ja', description: '새 설명' } }))),
    });
    const app = await createTestApp(repository);

    const response = await post(app, `/api/characters/${ID}/versions`, { baseVersionNo: 3, ...content });

    expect(response.statusCode).toBe(201);
    expect(CharacterSchema.parse(JSON.parse(response.body)).currentVersion).toMatchObject({ versionNo: 4, lang: 'ja', description: '새 설명' });
    expect(repository.publishVersion).toHaveBeenCalledTimes(1);
    expect(repository.publishVersion).toHaveBeenCalledWith(LOCAL_USER_ID, ID, 3, content);
  });

  it.each([
    ['누락', undefined],
    ['0', 0],
    ['음수', -2],
    ['소수', 1.5],
    ['문자열', '1'],
    ['null', null],
  ])('baseVersionNo가 %s이면 400이고 경로 baseVersionNo에 "기준 버전 번호가 필요합니다."가 있다', async (_label, baseVersionNo) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);
    const payload = baseVersionNo === undefined ? content : { baseVersionNo, ...content };

    const response = await post(app, `/api/characters/${ID}/versions`, payload);

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path: 'baseVersionNo', message: '기준 버전 번호가 필요합니다.' }]);
    assertNoRepositoryCalls(repository);
  });

  it('내용 필드를 빠뜨리면(부분 갱신 불가) 해당 경로로 400이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);
    const incomplete = without(content, 'description');

    const response = await post(app, `/api/characters/${ID}/versions`, { baseVersionNo: 1, ...incomplete });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details?.map((detail) => detail.path)).toEqual(['description']);
    assertNoRepositoryCalls(repository);
  });

  it('이름이나 알 수 없는 키를 보내면 400이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await post(app, `/api/characters/${ID}/versions`, { baseVersionNo: 1, ...content, name: '개명 시도', creatorNotes: 'x' });

    expect(response.statusCode).toBe(400);
    assertNoRepositoryCalls(repository);
  });

  it('내용 필드 검증(한도, 목록 항목 경로, NUL)은 생성과 같다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await post(app, `/api/characters/${ID}/versions`, {
      baseVersionNo: 1,
      ...content,
      description: 'x'.repeat(20_001),
      alternateGreetings: ['가', ' '],
      systemPrompt: 'a\u0000',
    });

    expect(response.statusCode).toBe(400);
    const paths = errorBody(response.body).details?.map((detail) => detail.path).sort();
    expect(paths).toEqual(['alternateGreetings.1', 'description', 'systemPrompt']);
    assertNoRepositoryCalls(repository);
  });

  it('기준 버전이 낡으면 409 CONFLICT "Character version is out of date"이고 details가 없다', async () => {
    const app = await createTestApp(fakeRepository({ publishVersion: () => Promise.resolve(err({ kind: 'version_conflict' })) }));

    const response = await post(app, `/api/characters/${ID}/versions`, { baseVersionNo: 1, ...content });

    expect(response.statusCode).toBe(409);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'CONFLICT', message: 'Character version is out of date' } });
  });

  it('없거나 삭제된 캐릭터는 409가 아니라 404 NOT_FOUND다', async () => {
    const app = await createTestApp(fakeRepository({ publishVersion: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await post(app, `/api/characters/${ID}/versions`, { baseVersionNo: 1, ...content });

    expect(response.statusCode).toBe(404);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'NOT_FOUND', message: 'Character not found' } });
  });

  it('잘못된 id는 400이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await post(app, '/api/characters/not-a-uuid/versions', { baseVersionNo: 1, ...content });

    expect(response.statusCode).toBe(400);
    assertNoRepositoryCalls(repository);
  });

  it('저장소 예외(예: 불변식 위반)는 500 INTERNAL이고 내부 정보가 없다', async () => {
    const app = await createTestApp(fakeRepository({ publishVersion: () => Promise.reject(new Error(`active character has no current version ${SECRET_MARKER}`)) }));

    const response = await post(app, `/api/characters/${ID}/versions`, { baseVersionNo: 1, ...content });

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
  });
});

describe('POST /api/characters/token-estimate (T1)', () => {
  function fakeEstimator(overrides: Partial<TokenEstimator> = {}) {
    const count = vi.fn((text: string) => text.length);
    const estimator: TokenEstimator = { method: 'tokenizer', tokenizerId: 'example/tokenizer', count, ...overrides };
    return { estimator, count };
  }

  it('블록 ①의 필드를 "\\n\\n"으로 이어 센다: 200 { tokens, method, tokenizer, budget: 3000 }', async () => {
    const { estimator, count } = fakeEstimator();
    const app = await createTestApp(fakeRepository(), estimator);

    const response = await post(app, '/api/characters/token-estimate', {
      systemPrompt: 'sys',
      description: 'desc',
      personality: 'per',
      scenario: 'sce',
      exampleDialogs: ['dlg1', 'dlg2'],
    });

    expect(response.statusCode).toBe(200);
    const body = CharacterTokenEstimateSchema.parse(JSON.parse(response.body));
    expect(body).toEqual({ tokens: 'sys\n\ndesc\n\nper\n\nsce\n\ndlg1\n\ndlg2'.length, method: 'tokenizer', tokenizer: 'example/tokenizer', budget: 3000 });
    expect(count).toHaveBeenCalledTimes(1);
    expect(count).toHaveBeenCalledWith('sys\n\ndesc\n\nper\n\nsce\n\ndlg1\n\ndlg2');
  });

  it('빈 값은 건너뛰고 {{char}}/{{user}} 매크로는 치환하지 않고 센다', async () => {
    const { estimator, count } = fakeEstimator();
    const app = await createTestApp(fakeRepository(), estimator);

    await post(app, '/api/characters/token-estimate', { description: '{{char}}는 {{user}}를 만난다', exampleDialogs: ['{{user}}: 안녕'] });

    expect(count).toHaveBeenCalledWith('{{char}}는 {{user}}를 만난다\n\n{{user}}: 안녕');
  });

  it('모든 필드가 비어 있으면(빈 객체 포함) 추정기를 부르지 않고 tokens 0이다', async () => {
    const { estimator, count } = fakeEstimator();
    const app = await createTestApp(fakeRepository(), estimator);

    const empty = await post(app, '/api/characters/token-estimate', {});
    const blank = await post(app, '/api/characters/token-estimate', { systemPrompt: '', description: '', exampleDialogs: [] });

    for (const response of [empty, blank]) {
      expect(response.statusCode).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ tokens: 0, method: 'tokenizer', tokenizer: 'example/tokenizer', budget: 3000 });
    }
    expect(count).not.toHaveBeenCalled();
  });

  it('휴리스틱 추정기이면 method heuristic, tokenizer null을 돌려준다', async () => {
    const { estimator } = fakeEstimator({ method: 'heuristic', tokenizerId: null });
    const app = await createTestApp(fakeRepository(), estimator);

    const response = await post(app, '/api/characters/token-estimate', { description: 'abcd' });

    expect(JSON.parse(response.body)).toEqual({ tokens: 4, method: 'heuristic', tokenizer: null, budget: 3000 });
  });

  it('토크나이저 파일이 없는 실제 부팅 경로: 휴리스틱으로 대체되어 200 (T3)', async () => {
    // buildEnv가 존재하지 않는 TOKENIZER_CACHE_DIR을 쓴다. 추정기를 덮어쓰지 않는다.
    const app = await createTestApp(fakeRepository());

    const response = await post(app, '/api/characters/token-estimate', { description: 'abcd', personality: '가나' });

    expect(response.statusCode).toBe(200);
    // 'abcd\n\n가나' = ASCII 6자(\n\n 포함) 1.5토큰 + 한글 2 = 3.5 -> 4
    expect(JSON.parse(response.body)).toEqual({ tokens: 4, method: 'heuristic', tokenizer: null, budget: 3000 });
  });

  it.each(['greeting', 'alternateGreetings', 'postHistoryInstructions', 'name', 'lang', 'baseVersionNo'])(
    '블록 ①에 들어가지 않는 키 %s를 보내면 400 알 수 없는 키이고 추정하지 않는다',
    async (key) => {
      const { estimator, count } = fakeEstimator();
      const app = await createTestApp(fakeRepository(), estimator);

      const response = await post(app, '/api/characters/token-estimate', { description: 'a', [key]: key === 'alternateGreetings' ? ['x'] : 'x' });

      expect(response.statusCode).toBe(400);
      const error = errorBody(response.body);
      expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
      expect(error.details?.map((detail) => detail.path)).toEqual(['']);
      expect(count).not.toHaveBeenCalled();
    },
  );

  it('필드 한도 초과/NUL/공백 항목은 400이다', async () => {
    const { estimator, count } = fakeEstimator();
    const app = await createTestApp(fakeRepository(), estimator);

    const response = await post(app, '/api/characters/token-estimate', {
      description: 'x'.repeat(20_001),
      exampleDialogs: [' ', 'a\u0000'],
    });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details?.map((detail) => detail.path).sort()).toEqual(['description', 'exampleDialogs.0', 'exampleDialogs.1']);
    expect(count).not.toHaveBeenCalled();
  });

  it('저장하지 않는 계산이다: 저장소를 전혀 호출하지 않는다 (POST /characters 생성과 충돌하지 않는다)', async () => {
    const repository = fakeRepository();
    const { estimator } = fakeEstimator();
    const app = await createTestApp(repository, estimator);

    await post(app, '/api/characters/token-estimate', { description: 'a' });

    assertNoRepositoryCalls(repository);
  });

  describe(':id 경로와 충돌하지 않는다 (route collision)', () => {
    it('GET /api/characters/token-estimate는 :id 경로로 처리되어 400 Invalid UUID이고 추정 라우트가 아니다', async () => {
      const repository = fakeRepository();
      const app = await createTestApp(repository, fakeEstimator().estimator);

      const response = await app.inject({ method: 'GET', url: '/api/characters/token-estimate' });

      expect(response.statusCode).toBe(400);
      expect(errorBody(response.body).code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
      assertNoRepositoryCalls(repository);
    });

    it('PATCH와 DELETE /api/characters/token-estimate도 :id(UUID 아님)로 400이다', async () => {
      const repository = fakeRepository();
      const app = await createTestApp(repository, fakeEstimator().estimator);

      const patch = await app.inject({ method: 'PATCH', url: '/api/characters/token-estimate', headers: JSON_HEADERS, payload: { name: 'a' } });
      const remove = await app.inject({ method: 'DELETE', url: '/api/characters/token-estimate', headers: { origin: ORIGIN } });

      expect(patch.statusCode).toBe(400);
      expect(remove.statusCode).toBe(400);
      assertNoRepositoryCalls(repository);
    });

    it('POST /api/characters/token-estimate/versions는 버전 발행 라우트(:id=token-estimate)라 400이다', async () => {
      const repository = fakeRepository();
      const app = await createTestApp(repository, fakeEstimator().estimator);

      const response = await post(app, '/api/characters/token-estimate/versions', { baseVersionNo: 1 });

      expect(response.statusCode).toBe(400);
      assertNoRepositoryCalls(repository);
    });

    it('UUID id의 GET/POST versions는 추정 라우트로 가지 않는다', async () => {
      const { estimator, count } = fakeEstimator();
      const app = await createTestApp(fakeRepository(), estimator);

      await app.inject({ method: 'GET', url: `/api/characters/${ID}` });

      expect(count).not.toHaveBeenCalled();
    });
  });
});

describe('mutation guard 연동 (AC12)', () => {
  const MUTATIONS: readonly (readonly [string, 'POST' | 'PATCH' | 'DELETE', string, Record<string, unknown> | undefined])[] = [
    ['POST /characters', 'POST', '/api/characters', { name: 'a' }],
    ['PATCH /characters/:id', 'PATCH', `/api/characters/${ID}`, { name: 'a' }],
    ['DELETE /characters/:id', 'DELETE', `/api/characters/${ID}`, undefined],
    ['POST /characters/:id/versions', 'POST', `/api/characters/${ID}/versions`, { baseVersionNo: 1 }],
    ['POST /characters/token-estimate', 'POST', '/api/characters/token-estimate', { description: 'a' }],
  ];

  it.each(MUTATIONS)('%s: 교차 출처 Origin이면 403 FORBIDDEN이고 저장소를 호출하지 않는다', async (_label, method, url, payload) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({
      method,
      url,
      headers: { origin: 'http://evil.example', ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload }),
    });

    expect(response.statusCode).toBe(403);
    expect(errorBody(response.body).code).toBe(API_ERROR_CODES.FORBIDDEN);
    assertNoRepositoryCalls(repository);
  });

  it.each(MUTATIONS)('%s: Origin도 Sec-Fetch-Site도 없으면 403이다', async (_label, method, url, payload) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({
      method,
      url,
      ...(payload === undefined ? {} : { headers: { 'content-type': 'application/json' }, payload }),
    });

    expect(response.statusCode).toBe(403);
    assertNoRepositoryCalls(repository);
  });

  it.each(MUTATIONS.filter(([, , , payload]) => payload !== undefined))('%s: text/plain 본문은 415 UNSUPPORTED_MEDIA_TYPE이다', async (_label, method, url) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method, url, headers: { origin: ORIGIN, 'content-type': 'text/plain' }, payload: 'name=a' });

    expect(response.statusCode).toBe(415);
    expect(errorBody(response.body).code).toBe(API_ERROR_CODES.UNSUPPORTED_MEDIA_TYPE);
    assertNoRepositoryCalls(repository);
  });
});

describe('요청 본문 상한 (Body)', () => {
  it('운영과 테스트가 같은 4 MiB 상한을 쓴다', () => {
    expect(API_BODY_LIMIT_BYTES).toBe(4 * 1024 * 1024);
  });

  it('최악 크기의 유효한 생성 본문(약 1.7 MB 한글)을 받아들인다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);
    const body = { ...worstCaseBody(), description: '가'.repeat(20_000), alternateGreetings: Array.from({ length: 20 }, () => '가'.repeat(10_000)), exampleDialogs: Array.from({ length: 30 }, () => '나'.repeat(10_000)) };
    const payload = JSON.stringify(body);
    expect(Buffer.byteLength(payload)).toBeGreaterThan(1024 * 1024);

    const response = await app.inject({ method: 'POST', url: '/api/characters', headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(201);
    expect(repository.create).toHaveBeenCalledTimes(1);
  });

  it('모든 글자를 \\uXXXX로 이스케이프한 최악 직렬화(약 3.4 MB, 4 MiB 미만)도 받아들인다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);
    const body = worstCaseBody();
    const escaped = (value: string) => `"${escapeEveryChar(value)}"`;
    const list = (items: readonly string[]) => `[${items.map(escaped).join(',')}]`;
    const payload = [
      '{',
      `"name":${escaped(body.name)},`,
      `"description":${escaped(body.description)},`,
      `"personality":${escaped(body.personality)},`,
      `"scenario":${escaped(body.scenario)},`,
      `"greeting":${escaped(body.greeting)},`,
      `"alternateGreetings":${list(body.alternateGreetings)},`,
      `"exampleDialogs":${list(body.exampleDialogs)},`,
      `"systemPrompt":${escaped(body.systemPrompt)},`,
      `"postHistoryInstructions":${escaped(body.postHistoryInstructions)},`,
      '"lang":"ja"',
      '}',
    ].join('');
    expect(Buffer.byteLength(payload)).toBeGreaterThan(3 * 1024 * 1024);
    expect(Buffer.byteLength(payload)).toBeLessThan(API_BODY_LIMIT_BYTES);

    const response = await app.inject({ method: 'POST', url: '/api/characters', headers: JSON_HEADERS, payload });

    expect(response.statusCode, response.body.slice(0, 200)).toBe(201);
    expect(repository.create).toHaveBeenCalledTimes(1);
    const call = repository.create.mock.calls[0];
    expect(call?.[1].content.description).toBe('d'.repeat(20_000));
  });

  it('버전 발행도 같은 최악 크기 본문을 받아들인다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);
    const content = without({ ...worstCaseBody() }, 'name');

    const response = await post(app, `/api/characters/${ID}/versions`, { baseVersionNo: 1, ...content });

    expect(response.statusCode).toBe(201);
    expect(repository.publishVersion).toHaveBeenCalledTimes(1);
  });

  it('기본 1 MiB를 넘는 토큰 추정 본문도 받아들인다 (같은 상한)', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await post(app, '/api/characters/token-estimate', {
      description: '가'.repeat(20_000),
      exampleDialogs: Array.from({ length: 30 }, () => '나'.repeat(10_000)),
    });

    expect(response.statusCode).toBe(200);
  });

  it('4 MiB를 넘는 본문은 413 PAYLOAD_TOO_LARGE이고 저장소를 호출하지 않으며 내용을 되돌려주지 않는다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);
    const payload = JSON.stringify({ name: 'a', description: `${SECRET_MARKER}${'x'.repeat(API_BODY_LIMIT_BYTES)}` });

    const response = await app.inject({ method: 'POST', url: '/api/characters', headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(413);
    const error = errorBody(response.body);
    expect(error.code).toBe('PAYLOAD_TOO_LARGE');
    expect(response.body).not.toContain(SECRET_MARKER);
    assertNoRepositoryCalls(repository);
  });

  it('토큰 추정과 버전 발행도 4 MiB 초과 시 413이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);
    const big = 'x'.repeat(API_BODY_LIMIT_BYTES + 1);

    const estimate = await app.inject({ method: 'POST', url: '/api/characters/token-estimate', headers: JSON_HEADERS, payload: JSON.stringify({ description: big }) });
    const publish = await app.inject({ method: 'POST', url: `/api/characters/${ID}/versions`, headers: JSON_HEADERS, payload: JSON.stringify({ baseVersionNo: 1, description: big }) });

    expect(estimate.statusCode).toBe(413);
    expect(publish.statusCode).toBe(413);
    assertNoRepositoryCalls(repository);
  });

  it('한도 직전(4 MiB 이하)이지만 필드 한도를 넘는 본문은 413이 아니라 400 VALIDATION_FAILED다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await post(app, '/api/characters', { name: 'a', description: 'x'.repeat(3 * 1024 * 1024) });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
  });
});
