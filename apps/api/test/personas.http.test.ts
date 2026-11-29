import type { NestApplicationOptions } from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { err, ok, API_ERROR_CODES, ApiErrorSchema, LOCAL_USER_ID, PersonaIdSchema, PersonaListResponseSchema, PersonaSchema } from '@lcc/shared';
import type { PersonaId } from '@lcc/shared';
import type { PersonaRecord, PersonaRepository } from '@lcc/db';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { API_GLOBAL_PREFIX } from '../src/app.factory.js';
import { AppModule } from '../src/app.module.js';
import { registerMutationGuard } from '../src/common/mutation-guard.js';
import { PERSONA_REPOSITORY } from '../src/personas/personas.service.js';
import { buildRuntimeConfig, silentLogger } from './support.js';

// /api/personas 컨트롤러 + 서비스 + 파이프 + 필터 + mutation guard를 가짜 저장소로 검증한다 (DB 없음)

const APP_OPTIONS: Readonly<Pick<NestApplicationOptions, 'logger'>> = { logger: false };
const ORIGIN = 'http://127.0.0.1:3000';
const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' } as const;
const SECRET_MARKER = 'example-internal-marker';

function record(overrides: Partial<PersonaRecord> = {}): PersonaRecord {
  return {
    id: PersonaIdSchema.parse(randomUUID()),
    name: '예시 페르소나',
    description: '',
    isDefault: false,
    sessionCount: 0,
    createdAt: new Date('2026-01-02T03:04:05.678Z'),
    updatedAt: new Date('2026-01-02T03:04:06.789Z'),
    ...overrides,
  };
}

interface FakeRepository extends PersonaRepository {
  readonly list: ReturnType<typeof vi.fn<PersonaRepository['list']>>;
  readonly create: ReturnType<typeof vi.fn<PersonaRepository['create']>>;
  readonly update: ReturnType<typeof vi.fn<PersonaRepository['update']>>;
  readonly remove: ReturnType<typeof vi.fn<PersonaRepository['remove']>>;
}

function fakeRepository(overrides: Partial<PersonaRepository> = {}): FakeRepository {
  return {
    list: vi.fn<PersonaRepository['list']>(overrides.list ?? (() => Promise.resolve([]))),
    create: vi.fn<PersonaRepository['create']>(overrides.create ?? ((_owner, data) => Promise.resolve(ok(record(data))))),
    update: vi.fn<PersonaRepository['update']>(overrides.update ?? (() => Promise.resolve(ok(record())))),
    remove: vi.fn<PersonaRepository['remove']>(overrides.remove ?? (() => Promise.resolve(ok(undefined)))),
  };
}

const apps: NestFastifyApplication[] = [];

async function createTestApp(repository: PersonaRepository): Promise<NestFastifyApplication> {
  const config = await buildRuntimeConfig();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] })
    .overrideProvider(PERSONA_REPOSITORY)
    .useValue(repository)
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), APP_OPTIONS);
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

describe('GET /api/personas', () => {
  it('빈 목록이면 200 { items: [] }이다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'GET', url: '/api/personas' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(JSON.parse(response.body)).toEqual({ items: [] });
  });

  it('저장소 기록을 DTO로 바꾼다 (Date는 ISO 문자열)이고 현재 사용자로 조회한다', async () => {
    const first = record({ name: '첫째', isDefault: true, sessionCount: 3 });
    const repository = fakeRepository({ list: () => Promise.resolve([first, record({ name: '둘째' })]) });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'GET', url: '/api/personas' });

    expect(response.statusCode).toBe(200);
    const body = PersonaListResponseSchema.parse(JSON.parse(response.body));
    expect(body.items.map((item) => item.name)).toEqual(['첫째', '둘째']);
    expect(body.items[0]).toEqual({
      id: first.id,
      name: '첫째',
      description: '',
      isDefault: true,
      sessionCount: 3,
      createdAt: '2026-01-02T03:04:05.678Z',
      updatedAt: '2026-01-02T03:04:06.789Z',
    });
    expect(repository.list).toHaveBeenCalledWith(LOCAL_USER_ID);
  });

  it('GET은 Origin/Sec-Fetch-Site 없이도 통과한다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'GET', url: '/api/personas', headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' } });

    expect(response.statusCode).toBe(200);
  });
});

describe('POST /api/personas', () => {
  it('유효한 본문은 201과 Persona DTO를 돌려주고 기본값을 채워 저장소에 넘긴다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/personas', headers: JSON_HEADERS, payload: { name: '  새 페르소나  ' } });

    expect(response.statusCode).toBe(201);
    const persona = PersonaSchema.parse(JSON.parse(response.body));
    expect(persona).toMatchObject({ name: '새 페르소나', description: '', isDefault: false, sessionCount: 0 });
    expect(repository.create).toHaveBeenCalledTimes(1);
    expect(repository.create).toHaveBeenCalledWith(LOCAL_USER_ID, { name: '새 페르소나', description: '', isDefault: false });
  });

  it('description과 isDefault를 함께 보낼 수 있다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({
      method: 'POST',
      url: '/api/personas',
      headers: JSON_HEADERS,
      payload: { name: 'a', description: '설명', isDefault: true },
    });

    expect(response.statusCode).toBe(201);
    expect(repository.create).toHaveBeenCalledWith(LOCAL_USER_ID, { name: 'a', description: '설명', isDefault: true });
    expect(JSON.parse(response.body)).toMatchObject({ isDefault: true, description: '설명' });
  });

  it('application/json; charset=utf-8 Content-Type도 허용한다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({
      method: 'POST',
      url: '/api/personas',
      headers: { origin: ORIGIN, 'content-type': 'application/json; charset=utf-8' },
      payload: JSON.stringify({ name: 'a' }),
    });

    expect(response.statusCode).toBe(201);
  });

  it.each([
    ['빈 이름', { name: '' }, 'name'],
    ['공백뿐인 이름', { name: '   ' }, 'name'],
    ['이름 누락', {}, 'name'],
    ['이름이 숫자', { name: 5 }, 'name'],
    ['81자 이름', { name: 'a'.repeat(81) }, 'name'],
    ['2001자 설명', { name: 'a', description: 'b'.repeat(2001) }, 'description'],
    ['설명이 숫자', { name: 'a', description: 1 }, 'description'],
    ['isDefault가 문자열', { name: 'a', isDefault: 'true' }, 'isDefault'],
    ['알 수 없는 키', { name: 'a', ownerId: randomUUID() }, ''],
  ])('%s는 400 VALIDATION_FAILED이고 details 경로는 %j이며 저장소를 호출하지 않는다', async (_label, payload, path) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/personas', headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details?.map((detail) => detail.path)).toContain(path);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it.each([
    ['이름에 NUL', { name: 'a\u0000b' }, 'name'],
    ['NUL만 있는 이름', { name: '\u0000' }, 'name'],
    ['설명에 NUL', { name: 'a', description: 'b\u0000c' }, 'description'],
  ])('%s는 400 VALIDATION_FAILED이고 경로 %j에 NUL 오류 메시지가 있으며 저장소를 호출하지 않는다', async (_label, payload, path) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/personas', headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path, message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('빈 이름 오류 메시지는 "이름을 입력하세요."다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'POST', url: '/api/personas', headers: JSON_HEADERS, payload: { name: ' ' } });

    expect(errorBody(response.body).details).toEqual([{ path: 'name', message: '이름을 입력하세요.' }]);
  });

  it('JSON 배열이나 null 본문은 400이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    for (const payload of ['[]', 'null', '"text"', '5']) {
      const response = await app.inject({ method: 'POST', url: '/api/personas', headers: JSON_HEADERS, payload });
      expect(response.statusCode, payload).toBe(400);
    }
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('깨진 JSON은 400 BAD_REQUEST이고 보낸 본문 내용이 응답에 되돌아오지 않는다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/personas', headers: JSON_HEADERS, payload: `{"name": "${SECRET_MARKER}` });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).code).toBe('BAD_REQUEST');
    expect(response.body).not.toContain(SECRET_MARKER);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('저장소가 conflict를 돌려주면 409 CONFLICT다', async () => {
    const app = await createTestApp(fakeRepository({ create: () => Promise.resolve(err({ kind: 'conflict' })) }));

    const response = await app.inject({ method: 'POST', url: '/api/personas', headers: JSON_HEADERS, payload: { name: 'a', isDefault: true } });

    expect(response.statusCode).toBe(409);
    expect(errorBody(response.body)).toEqual({ code: 'CONFLICT', message: 'Persona was changed concurrently' });
  });

  it('저장소가 예상 못한 오류를 던지면 500 INTERNAL이고 내부 정보가 응답에 없다', async () => {
    const app = await createTestApp(
      fakeRepository({ create: () => Promise.reject(new Error(`insert failed postgres://example_user:${SECRET_MARKER}@db.example:5432/app`)) }),
    );

    const response = await app.inject({ method: 'POST', url: '/api/personas', headers: JSON_HEADERS, payload: { name: 'a' } });

    expect(response.statusCode).toBe(500);
    expect(errorBody(response.body)).toEqual({ code: 'INTERNAL', message: 'Internal server error' });
    expect(response.body).not.toContain(SECRET_MARKER);
  });

  it('저장소가 계약에 어긋나는 기록(음수 sessionCount)을 주면 500 RESPONSE_VALIDATION_FAILED다', async () => {
    const app = await createTestApp(fakeRepository({ create: () => Promise.resolve(ok(record({ sessionCount: -1 }))) }));

    const response = await app.inject({ method: 'POST', url: '/api/personas', headers: JSON_HEADERS, payload: { name: 'a' } });

    expect(response.statusCode).toBe(500);
    expect(errorBody(response.body).code).toBe(API_ERROR_CODES.RESPONSE_VALIDATION_FAILED);
  });
});

describe('PATCH /api/personas/:id', () => {
  const id: PersonaId = PersonaIdSchema.parse(randomUUID());

  it('유효한 부분 수정은 200과 Persona DTO를 돌려주고 보낸 필드만 저장소에 넘긴다', async () => {
    const repository = fakeRepository({ update: () => Promise.resolve(ok(record({ id, name: '새 이름', isDefault: true }))) });
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/personas/${id}`, headers: JSON_HEADERS, payload: { name: ' 새 이름 ', isDefault: true } });

    expect(response.statusCode).toBe(200);
    expect(PersonaSchema.parse(JSON.parse(response.body))).toMatchObject({ id, name: '새 이름', isDefault: true });
    expect(repository.update).toHaveBeenCalledWith(LOCAL_USER_ID, id, { name: '새 이름', isDefault: true });
  });

  it('isDefault: false(기본 해제)만 보내도 통과한다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/personas/${id}`, headers: JSON_HEADERS, payload: { isDefault: false } });

    expect(response.statusCode).toBe(200);
    expect(repository.update).toHaveBeenCalledWith(LOCAL_USER_ID, id, { isDefault: false });
  });

  it('빈 객체는 400 "변경할 항목이 없습니다."다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/personas/${id}`, headers: JSON_HEADERS, payload: {} });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details).toEqual([{ path: '', message: '변경할 항목이 없습니다.' }]);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it.each([
    ['빈 이름', { name: '' }, 'name'],
    ['81자 이름', { name: 'a'.repeat(81) }, 'name'],
    ['2001자 설명', { description: 'b'.repeat(2001) }, 'description'],
    ['알 수 없는 키', { name: 'a', sessionCount: 9 }, ''],
  ])('%s는 400이다', async (_label, payload, path) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/personas/${id}`, headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details?.map((detail) => detail.path)).toContain(path);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it.each([
    ['이름에 NUL', { name: 'a\u0000b' }, 'name'],
    ['설명에 NUL', { description: 'b\u0000c' }, 'description'],
  ])('%s는 400 VALIDATION_FAILED이고 경로 %j에 NUL 오류 메시지가 있으며 저장소를 호출하지 않는다', async (_label, payload, path) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/personas/${id}`, headers: JSON_HEADERS, payload });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path, message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it.each(['not-a-uuid', '123', 'zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz', `${randomUUID()}x`])('잘못된 id %j는 400이고 details 경로는 빈 문자열이다', async (badId) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'PATCH', url: `/api/personas/${badId}`, headers: JSON_HEADERS, payload: { name: 'a' } });

    expect(response.statusCode).toBe(400);
    const error = errorBody(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details?.map((detail) => detail.path)).toEqual(['']);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('없거나 삭제된 id는 404 NOT_FOUND "Persona not found"다', async () => {
    const app = await createTestApp(fakeRepository({ update: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await app.inject({ method: 'PATCH', url: `/api/personas/${randomUUID()}`, headers: JSON_HEADERS, payload: { name: 'a' } });

    expect(response.statusCode).toBe(404);
    expect(errorBody(response.body)).toEqual({ code: 'NOT_FOUND', message: 'Persona not found' });
  });

  it('저장소가 conflict를 돌려주면 409 CONFLICT다', async () => {
    const app = await createTestApp(fakeRepository({ update: () => Promise.resolve(err({ kind: 'conflict' })) }));

    const response = await app.inject({ method: 'PATCH', url: `/api/personas/${id}`, headers: JSON_HEADERS, payload: { isDefault: true } });

    expect(response.statusCode).toBe(409);
    expect(errorBody(response.body).code).toBe('CONFLICT');
  });
});

describe('DELETE /api/personas/:id', () => {
  const id: PersonaId = PersonaIdSchema.parse(randomUUID());

  it('본문과 Content-Type 없이 호출하면 204이고 응답 본문이 비어 있다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'DELETE', url: `/api/personas/${id}`, headers: { origin: ORIGIN } });

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect(repository.remove).toHaveBeenCalledWith(LOCAL_USER_ID, id);
  });

  it('Origin 대신 Sec-Fetch-Site: same-origin만 있어도 204다', async () => {
    const app = await createTestApp(fakeRepository());

    const response = await app.inject({ method: 'DELETE', url: `/api/personas/${id}`, headers: { 'sec-fetch-site': 'same-origin' } });

    expect(response.statusCode).toBe(204);
  });

  it('없거나 이미 삭제된 id는 404 NOT_FOUND다', async () => {
    const app = await createTestApp(fakeRepository({ remove: () => Promise.resolve(err({ kind: 'not_found' })) }));

    const response = await app.inject({ method: 'DELETE', url: `/api/personas/${id}`, headers: { origin: ORIGIN } });

    expect(response.statusCode).toBe(404);
    expect(errorBody(response.body)).toEqual({ code: 'NOT_FOUND', message: 'Persona not found' });
  });

  it('잘못된 id는 400이고 저장소를 호출하지 않는다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'DELETE', url: '/api/personas/not-a-uuid', headers: { origin: ORIGIN } });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).details?.map((detail) => detail.path)).toEqual(['']);
    expect(repository.remove).not.toHaveBeenCalled();
  });

  it('저장소 예외는 500 INTERNAL이다', async () => {
    const app = await createTestApp(fakeRepository({ remove: () => Promise.reject(new Error(SECRET_MARKER)) }));

    const response = await app.inject({ method: 'DELETE', url: `/api/personas/${id}`, headers: { origin: ORIGIN } });

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain(SECRET_MARKER);
  });
});

describe('mutation guard 연동 (AC2.1, AC2.2)', () => {
  const id: PersonaId = PersonaIdSchema.parse(randomUUID());

  function untouched(repository: FakeRepository): void {
    expect(repository.list).not.toHaveBeenCalled();
    expect(repository.create).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
    expect(repository.remove).not.toHaveBeenCalled();
  }

  it.each([
    ['POST', '/api/personas', { name: 'a' }],
    ['PUT', '/api/personas', { name: 'a' }],
    ['PATCH', `/api/personas/${id}`, { name: 'a' }],
    ['DELETE', `/api/personas/${id}`, undefined],
  ] as const)('%s %s: Origin: http://evil.example은 403 FORBIDDEN이고 저장소를 호출하지 않는다', async (method, url, payload) => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({
      method,
      url,
      headers: { origin: 'http://evil.example', ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload }),
    });

    expect(response.statusCode).toBe(403);
    expect(errorBody(response.body)).toEqual({ code: 'FORBIDDEN', message: 'Cross-site request rejected' });
    untouched(repository);
  });

  it('Origin 없이 Sec-Fetch-Site가 cross-site, same-site, 없음이면 403이다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, {}]) {
      const response = await app.inject({ method: 'DELETE', url: `/api/personas/${id}`, headers });
      expect(response.statusCode, JSON.stringify(headers)).toBe(403);
    }
    untouched(repository);
  });

  it('text/plain, x-www-form-urlencoded 본문은 415 UNSUPPORTED_MEDIA_TYPE이고 저장소를 호출하지 않는다', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/personas',
        headers: { origin: ORIGIN, 'content-type': contentType },
        payload: 'name=example',
      });
      expect(response.statusCode, contentType).toBe(415);
      expect(errorBody(response.body)).toEqual({ code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' });
    }
    untouched(repository);
  });

  it('Content-Type: application/json이지만 본문이 비어 있으면 400 BAD_REQUEST다 (Fastify FST_ERR_CTP_EMPTY_JSON_BODY, 클라이언트는 본문 없을 때 Content-Type을 보내지 않는다)', async () => {
    const repository = fakeRepository();
    const app = await createTestApp(repository);

    const response = await app.inject({ method: 'POST', url: '/api/personas', headers: { origin: ORIGIN, 'content-type': 'application/json' } });

    expect(response.statusCode).toBe(400);
    expect(errorBody(response.body).code).toBe('BAD_REQUEST');
    untouched(repository);
  });

  it('존재하지 않는 경로로의 교차 출처 변경 요청도 404가 아니라 403이다', async () => {
    const app = await createTestApp(fakeRepository());

    const forbidden = await app.inject({ method: 'POST', url: '/api/nope', headers: { origin: 'http://evil.example' } });
    const allowed = await app.inject({ method: 'POST', url: '/api/nope', headers: { origin: ORIGIN } });

    expect(forbidden.statusCode).toBe(403);
    expect(allowed.statusCode).toBe(404);
  });
});
