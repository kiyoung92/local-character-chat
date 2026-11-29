import { loadModelsConfig } from '@lcc/adapters';
import { createDbClient, runMigrations, seedLocalUser } from '@lcc/db';
import type { DbClient } from '@lcc/db';
import { ApiErrorSchema, LOCAL_USER_ID, PersonaListResponseSchema, PersonaSchema } from '@lcc/shared';
import type { Persona } from '@lcc/shared';
import { startPostgres } from '@lcc/testing';
import type { PostgresTestContainer } from '@lcc/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { WORKSPACE_ROOT, buildEnv, silentLogger } from '../support.js';

// /api/personas 종단 간 검증: createApp(mutation guard 포함) + 실제 Postgres(마이그레이션 + local 사용자 시드)
// AC2.1(교차 출처 거부 + DB 변경 없음), AC2.2(Content-Type), AC2.3(검증/404), AC2.4(기본 하나, 동시성), AC2.5(soft delete)

let postgres: PostgresTestContainer;
let app: NestFastifyApplication;
let seedClient: DbClient;

// buildEnv의 기본 API_PORT(3000)/WEB_DEV_PORT(5173)에서 파생한 허용 Host와 Origin
const HOST = '127.0.0.1:3000';
const ORIGIN = 'http://127.0.0.1:3000';
const EVIL_ORIGIN = 'http://evil.example';
const JSON_HEADERS = { host: HOST, origin: ORIGIN, 'content-type': 'application/json' } as const;
const BODYLESS_HEADERS = { host: HOST, origin: ORIGIN } as const;

beforeAll(async () => {
  postgres = await startPostgres();
  seedClient = createDbClient(postgres.url, { max: 4, applicationName: 'lcc-api-test-seed' });
  await runMigrations(seedClient.db);
  await seedLocalUser(seedClient.db);

  const models = await loadModelsConfig(path.join(WORKSPACE_ROOT, 'config', 'models.yaml'));
  if (!models.ok) {
    throw new Error(models.error.message);
  }
  // Kafka/Ollama는 연결할 수 없는 기본 주소다. 이 테스트의 요청은 프로브에 도달하지 않는다.
  const env = buildEnv({ DATABASE_URL: postgres.url, HEALTH_TIMEOUT_MS: '500' });
  app = await createApp({ env, models: models.value, logger: silentLogger() });
  app.useLogger(false);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close();
  await seedClient.close();
  await postgres.container.stop();
});

beforeEach(async () => {
  // personas와 이를 참조하는 모든 테이블(chat_sessions 등)과 캐릭터를 비운다. users(local 시드)는 유지한다.
  await seedClient.pool.query('TRUNCATE personas, characters CASCADE');
});

interface Reply {
  readonly status: number;
  readonly body: string;
  readonly contentType: string;
}

async function call(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS',
  url: string,
  options: { readonly headers?: Record<string, string>; readonly payload?: Record<string, unknown> | string } = {},
): Promise<Reply> {
  const response = await app.inject({
    method,
    url,
    headers: options.headers ?? (options.payload === undefined ? BODYLESS_HEADERS : JSON_HEADERS),
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  });
  return { status: response.statusCode, body: response.body, contentType: String(response.headers['content-type']) };
}

function json(reply: Reply): unknown {
  return JSON.parse(reply.body);
}

function errorOf(reply: Reply) {
  return ApiErrorSchema.parse(json(reply)).error;
}

async function createPersona(payload: Record<string, unknown>): Promise<Persona> {
  const reply = await call('POST', '/api/personas', { payload });
  expect(reply.status, reply.body).toBe(201);
  return PersonaSchema.parse(json(reply));
}

async function listPersonas(): Promise<readonly Persona[]> {
  const reply = await call('GET', '/api/personas', { headers: { host: HOST } });
  expect(reply.status, reply.body).toBe(200);
  return PersonaListResponseSchema.parse(json(reply)).items;
}

// DB 상태 스냅샷 (AC2.1 "DB 변경 없음" 검증용)
async function dbSnapshot(): Promise<string> {
  const personas = await seedClient.pool.query('SELECT id, owner_id, name, description, is_default, created_at, updated_at, deleted_at FROM personas ORDER BY id');
  const sessions = await seedClient.pool.query('SELECT id, persona_id FROM chat_sessions ORDER BY id');
  return JSON.stringify({ personas: personas.rows, sessions: sessions.rows });
}

async function insertSession(personaId: string, options: { readonly sessionDeleted?: boolean; readonly characterDeleted?: boolean } = {}): Promise<string> {
  const pool = seedClient.pool;
  const character = await pool.query<{ id: string }>('INSERT INTO characters (owner_id, name) VALUES ($1, $2) RETURNING id', [LOCAL_USER_ID, 'example-character']);
  const characterId = character.rows[0]?.id;
  const version = await pool.query<{ id: string }>(
    "INSERT INTO character_versions (character_id, version_no, lang, prompt_hash) VALUES ($1, 1, 'ko', 'hash') RETURNING id",
    [characterId],
  );
  const session = await pool.query<{ id: string }>(
    "INSERT INTO chat_sessions (owner_id, character_id, character_version_id, model_profile_id, persona_id) VALUES ($1, $2, $3, 'qwen3-8b', $4) RETURNING id",
    [LOCAL_USER_ID, characterId, version.rows[0]?.id, personaId],
  );
  const sessionId = session.rows[0]?.id;
  if (sessionId === undefined) {
    throw new Error('session insert returned no row');
  }
  if (options.sessionDeleted === true) {
    await pool.query('UPDATE chat_sessions SET deleted_at = now() WHERE id = $1', [sessionId]);
  }
  if (options.characterDeleted === true) {
    await pool.query('UPDATE characters SET deleted_at = now() WHERE id = $1', [characterId]);
  }
  return sessionId;
}

describe('AC2.1 교차 출처 변경 요청 거부 (DB 변경 없음)', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)('%s: Origin: http://evil.example은 403 FORBIDDEN이고 DB가 바뀌지 않는다', async (method) => {
    const existing = await createPersona({ name: '기존', isDefault: true });
    await insertSession(existing.id);
    const before = await dbSnapshot();
    const target = method === 'POST' || method === 'PUT' ? '/api/personas' : `/api/personas/${existing.id}`;
    const payload = method === 'DELETE' ? undefined : { name: 'evil', isDefault: false };

    const reply = await call(method, target, {
      headers: { host: HOST, origin: EVIL_ORIGIN, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload }),
    });

    expect(reply.status).toBe(403);
    expect(errorOf(reply)).toEqual({ code: 'FORBIDDEN', message: 'Cross-site request rejected' });
    expect(await dbSnapshot()).toBe(before);
    expect(await listPersonas()).toHaveLength(1);
  });

  it('Origin 없이 Sec-Fetch-Site가 cross-site, same-site이거나 없으면(헤더 없는 curl) 403이고 DB가 바뀌지 않는다', async () => {
    const existing = await createPersona({ name: '기존' });
    const before = await dbSnapshot();

    for (const extra of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, {}]) {
      const post = await call('POST', '/api/personas', { headers: { host: HOST, 'content-type': 'application/json', ...extra }, payload: { name: 'x' } });
      const del = await call('DELETE', `/api/personas/${existing.id}`, { headers: { host: HOST, ...extra } });
      expect(post.status, JSON.stringify(extra)).toBe(403);
      expect(del.status, JSON.stringify(extra)).toBe(403);
    }

    expect(await dbSnapshot()).toBe(before);
  });

  it('Origin: null, 다른 포트, 쉼표 목록도 403이다', async () => {
    const before = await dbSnapshot();

    for (const origin of ['null', 'http://127.0.0.1:3001', `${ORIGIN}, ${EVIL_ORIGIN}`, 'https://127.0.0.1:3000']) {
      const reply = await call('POST', '/api/personas', { headers: { host: HOST, origin, 'content-type': 'application/json' }, payload: { name: 'x' } });
      expect(reply.status, origin).toBe(403);
    }

    expect(await dbSnapshot()).toBe(before);
  });

  it('존재하지 않는 경로로의 교차 출처 변경 요청은 404가 아니라 403이다', async () => {
    const reply = await call('POST', '/api/nope', { headers: { host: HOST, origin: EVIL_ORIGIN } });

    expect(reply.status).toBe(403);
  });

  it('허용 출처(http://<ALLOWED_HOSTS 항목>, 대소문자 무시)는 통과한다', async () => {
    for (const origin of ['http://127.0.0.1:3000', 'http://localhost:3000', 'http://127.0.0.1:5173', 'HTTP://LocalHost:5173']) {
      const reply = await call('POST', '/api/personas', { headers: { host: HOST, origin, 'content-type': 'application/json' }, payload: { name: origin } });
      expect(reply.status, origin).toBe(201);
    }
    expect(await listPersonas()).toHaveLength(4);
  });

  it('Origin 없이 Sec-Fetch-Site가 same-origin 또는 none이면 통과한다', async () => {
    for (const site of ['same-origin', 'none']) {
      const reply = await call('POST', '/api/personas', { headers: { host: HOST, 'sec-fetch-site': site, 'content-type': 'application/json' }, payload: { name: site } });
      expect(reply.status, site).toBe(201);
    }
  });

  it('허용되지 않은 Host는 가드보다 먼저 421이다', async () => {
    const reply = await call('POST', '/api/personas', { headers: { host: 'evil.example', origin: ORIGIN, 'content-type': 'application/json' }, payload: { name: 'x' } });

    expect(reply.status).toBe(421);
    expect(await listPersonas()).toHaveLength(0);
  });
});

describe('AC2.2 Content-Type', () => {
  it('text/plain, x-www-form-urlencoded 본문은 415 UNSUPPORTED_MEDIA_TYPE이고 DB가 바뀌지 않는다', async () => {
    const existing = await createPersona({ name: '기존' });
    const before = await dbSnapshot();

    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'text/plain;charset=UTF-8']) {
      const post = await call('POST', '/api/personas', { headers: { host: HOST, origin: ORIGIN, 'content-type': contentType }, payload: 'name=example' });
      const patch = await call('PATCH', `/api/personas/${existing.id}`, { headers: { host: HOST, origin: ORIGIN, 'content-type': contentType }, payload: 'name=example' });
      expect(post.status, contentType).toBe(415);
      expect(patch.status, contentType).toBe(415);
      expect(errorOf(post)).toEqual({ code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' });
    }

    expect(await dbSnapshot()).toBe(before);
  });

  it('Content-Type 없는 본문은 415다', async () => {
    const reply = await call('POST', '/api/personas', { headers: BODYLESS_HEADERS, payload: '{"name":"x"}' });

    expect(reply.status).toBe(415);
  });

  it('application/json; charset=utf-8 본문은 통과한다', async () => {
    const reply = await call('POST', '/api/personas', {
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json; charset=utf-8' },
      payload: JSON.stringify({ name: '예시' }),
    });

    expect(reply.status).toBe(201);
  });

  it('본문 없는 DELETE는 Content-Type 없이 204이고 응답 본문이 비어 있다', async () => {
    const existing = await createPersona({ name: '삭제 대상' });

    const reply = await call('DELETE', `/api/personas/${existing.id}`, { headers: BODYLESS_HEADERS });

    expect(reply.status).toBe(204);
    expect(reply.body).toBe('');
  });

  it('Content-Type: application/json이고 본문이 비어 있으면 400 BAD_REQUEST다 (문서화된 계약: 본문이 없으면 Content-Type을 보내지 않는다)', async () => {
    const before = await dbSnapshot();

    const post = await call('POST', '/api/personas', { headers: JSON_HEADERS });

    expect(post.status).toBe(400);
    expect(errorOf(post).code).toBe('BAD_REQUEST');
    expect(await dbSnapshot()).toBe(before);
  });

  it('GET /api/health와 GET /api/personas는 교차 출처 Origin이어도 영향받지 않고, OPTIONS도 403이 아니다', async () => {
    const headers = { host: HOST, origin: EVIL_ORIGIN, 'sec-fetch-site': 'cross-site' };

    const health = await call('GET', '/api/health', { headers });
    const list = await call('GET', '/api/personas', { headers });
    const options = await call('OPTIONS', '/api/personas', { headers });

    expect([200, 503]).toContain(health.status);
    expect(list.status).toBe(200);
    expect(options.status).not.toBe(403);
    expect(options.status).not.toBe(415);
  });
});

describe('AC2.3 생성/수정/삭제 검증', () => {
  it('목록은 처음에 비어 있다 (페르소나 자동 생성 없음)', async () => {
    expect(await listPersonas()).toEqual([]);
  });

  it('POST는 201과 Persona DTO를 돌려주고 첫 페르소나도 자동으로 기본이 되지 않는다', async () => {
    const reply = await call('POST', '/api/personas', { payload: { name: '  예시 페르소나  ', description: '예시 설명' } });

    expect(reply.status).toBe(201);
    expect(reply.contentType).toContain('application/json');
    const persona = PersonaSchema.parse(json(reply));
    expect(persona).toMatchObject({ name: '예시 페르소나', description: '예시 설명', isDefault: false, sessionCount: 0 });
    expect(await listPersonas()).toEqual([persona]);
  });

  it('이름이 같은 페르소나를 여러 개 만들 수 있다', async () => {
    await createPersona({ name: '같은 이름' });
    await createPersona({ name: '같은 이름' });

    expect(await listPersonas()).toHaveLength(2);
  });

  it('목록은 생성 순서(created_at 오름차순)다', async () => {
    const names = ['하나', '둘', '셋'];
    for (const name of names) {
      await createPersona({ name });
    }

    expect((await listPersonas()).map((item) => item.name)).toEqual(names);
  });

  it.each([
    ['빈 이름', { name: '' }, 'name'],
    ['공백뿐인 이름', { name: '   ' }, 'name'],
    ['81자 이름', { name: 'a'.repeat(81) }, 'name'],
    ['2001자 설명', { name: 'a', description: 'b'.repeat(2001) }, 'description'],
    ['알 수 없는 키', { name: 'a', ownerId: LOCAL_USER_ID }, ''],
  ])('POST %s는 400 VALIDATION_FAILED이고 details 경로는 %j다', async (_label, payload, detailPath) => {
    const reply = await call('POST', '/api/personas', { payload });

    expect(reply.status).toBe(400);
    const error = errorOf(reply);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details?.map((detail) => detail.path)).toContain(detailPath);
    expect(await listPersonas()).toHaveLength(0);
  });

  it.each([
    ['이름에 NUL', { name: 'a\u0000b' }, 'name'],
    ['설명에 NUL', { name: 'a', description: 'b\u0000c' }, 'description'],
  ])('POST %s는 500이 아니라 400 VALIDATION_FAILED이고 DB가 바뀌지 않는다', async (_label, payload, detailPath) => {
    const reply = await call('POST', '/api/personas', { payload });

    expect(reply.status).toBe(400);
    const error = errorOf(reply);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details).toEqual([{ path: detailPath, message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
    expect(await listPersonas()).toHaveLength(0);
  });

  it.each([
    ['이름에 NUL', { name: 'x\u0000y' }, 'name'],
    ['설명에 NUL', { description: 'x\u0000y' }, 'description'],
  ])('PATCH %s는 500이 아니라 400 VALIDATION_FAILED이고 기존 값이 유지된다', async (_label, payload, detailPath) => {
    const created = await createPersona({ name: '이전', description: '이전 설명' });

    const reply = await call('PATCH', `/api/personas/${created.id}`, { payload });

    expect(reply.status).toBe(400);
    const error = errorOf(reply);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details).toEqual([{ path: detailPath, message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
    expect(await listPersonas()).toMatchObject([{ id: created.id, name: '이전', description: '이전 설명' }]);
  });

  it('이름 80자와 설명 2000자는 허용한다', async () => {
    const persona = await createPersona({ name: 'a'.repeat(80), description: 'b'.repeat(2000) });

    expect(persona.name).toHaveLength(80);
    expect(persona.description).toHaveLength(2000);
  });

  it('PATCH는 이름/설명을 바꾸고 200과 갱신된 DTO를 돌려준다', async () => {
    const created = await createPersona({ name: '이전', description: '이전 설명' });

    const reply = await call('PATCH', `/api/personas/${created.id}`, { payload: { name: '새 이름', description: '' } });

    expect(reply.status).toBe(200);
    const updated = PersonaSchema.parse(json(reply));
    expect(updated).toMatchObject({ id: created.id, name: '새 이름', description: '' });
    expect(Date.parse(updated.updatedAt)).toBeGreaterThan(Date.parse(created.updatedAt));
    expect(updated.createdAt).toBe(created.createdAt);
  });

  it('PATCH 빈 객체, 알 수 없는 키, 빈 이름은 400이다', async () => {
    const created = await createPersona({ name: '이전' });

    for (const payload of [{}, { extra: 1 }, { name: '' }]) {
      const reply = await call('PATCH', `/api/personas/${created.id}`, { payload });
      expect(reply.status, JSON.stringify(payload)).toBe(400);
    }
    expect((await listPersonas())[0]?.name).toBe('이전');
  });

  it('잘못된 형식의 id는 PATCH/DELETE 모두 400이다 (details 경로 빈 문자열)', async () => {
    const patch = await call('PATCH', '/api/personas/not-a-uuid', { payload: { name: 'a' } });
    const del = await call('DELETE', '/api/personas/not-a-uuid', { headers: BODYLESS_HEADERS });

    for (const reply of [patch, del]) {
      expect(reply.status).toBe(400);
      expect(errorOf(reply).details?.map((detail) => detail.path)).toEqual(['']);
    }
  });

  it('존재하지 않는 id는 PATCH/DELETE 모두 404 NOT_FOUND다', async () => {
    const unknownId = '00000000-0000-4000-8000-000000000001';

    const patch = await call('PATCH', `/api/personas/${unknownId}`, { payload: { name: 'a' } });
    const del = await call('DELETE', `/api/personas/${unknownId}`, { headers: BODYLESS_HEADERS });

    for (const reply of [patch, del]) {
      expect(reply.status).toBe(404);
      expect(errorOf(reply)).toEqual({ code: 'NOT_FOUND', message: 'Persona not found' });
    }
  });
});

describe('AC2.4 기본 페르소나는 정확히 하나', () => {
  function defaultsOf(items: readonly Persona[]): readonly string[] {
    return items.filter((item) => item.isDefault).map((item) => item.id);
  }

  it('기본 설정/해제를 반복해도 기본은 많아야 하나다', async () => {
    const a = await createPersona({ name: 'a' });
    const b = await createPersona({ name: 'b' });
    expect(defaultsOf(await listPersonas())).toEqual([]);

    await call('PATCH', `/api/personas/${a.id}`, { payload: { isDefault: true } });
    expect(defaultsOf(await listPersonas())).toEqual([a.id]);

    await call('PATCH', `/api/personas/${b.id}`, { payload: { isDefault: true } });
    expect(defaultsOf(await listPersonas())).toEqual([b.id]);

    await call('PATCH', `/api/personas/${b.id}`, { payload: { isDefault: false } });
    expect(defaultsOf(await listPersonas())).toEqual([]);
  });

  it('isDefault: true로 새로 만들면 이전 기본이 해제된다', async () => {
    const first = await createPersona({ name: 'a', isDefault: true });
    const second = await createPersona({ name: 'b', isDefault: true });

    expect(defaultsOf(await listPersonas())).toEqual([second.id]);
    expect(first.id).not.toBe(second.id);
  });

  it('5개 페르소나에 대한 20개 동시 기본 설정 PATCH는 모두 200이고 기본은 정확히 하나다', async () => {
    const created: Persona[] = [];
    for (let index = 0; index < 5; index += 1) {
      created.push(await createPersona({ name: `p${String(index)}` }));
    }

    const replies = await Promise.all(
      Array.from({ length: 20 }, (_unused, index) => {
        const target = created[index % created.length];
        return call('PATCH', `/api/personas/${target?.id ?? ''}`, { payload: { isDefault: true } });
      }),
    );

    expect(replies.map((reply) => reply.status)).toEqual(Array.from({ length: 20 }, () => 200));
    expect(defaultsOf(await listPersonas())).toHaveLength(1);
    const dbCount = await seedClient.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM personas WHERE is_default');
    expect(dbCount.rows[0]?.count).toBe('1');
  });

  it('20개 동시 기본 POST도 모두 201이고 기본은 정확히 하나다', async () => {
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_unused, index) => call('POST', '/api/personas', { payload: { name: `c${String(index)}`, isDefault: true } })),
    );

    expect(replies.map((reply) => reply.status)).toEqual(Array.from({ length: 20 }, () => 201));
    const items = await listPersonas();
    expect(items).toHaveLength(20);
    expect(defaultsOf(items)).toHaveLength(1);
  });

  it('기본 설정, 해제, 이름 변경을 섞은 24개 동시 PATCH도 500 없이 끝나고 기본은 많아야 하나다', async () => {
    const created: Persona[] = [];
    for (let index = 0; index < 4; index += 1) {
      created.push(await createPersona({ name: `p${String(index)}` }));
    }

    const replies = await Promise.all(
      Array.from({ length: 24 }, (_unused, index) => {
        const target = created[index % created.length];
        const payload = [{ isDefault: true }, { isDefault: false }, { name: `n${String(index)}` }][index % 3];
        return call('PATCH', `/api/personas/${target?.id ?? ''}`, { payload: payload ?? { name: 'x' } });
      }),
    );

    expect(replies.every((reply) => reply.status === 200), replies.map((reply) => reply.status).join(',')).toBe(true);
    expect(defaultsOf(await listPersonas()).length).toBeLessThanOrEqual(1);
  });

  it('삭제와 기본 설정이 경합해도 500이 없고 삭제된 페르소나는 기본으로 남지 않는다', async () => {
    for (let round = 0; round < 8; round += 1) {
      const target = await createPersona({ name: `target-${String(round)}` });
      const sibling = await createPersona({ name: `sibling-${String(round)}`, isDefault: true });

      const replies = await Promise.all([
        call('PATCH', `/api/personas/${target.id}`, { payload: { isDefault: true } }),
        call('DELETE', `/api/personas/${target.id}`, { headers: BODYLESS_HEADERS }),
        call('PATCH', `/api/personas/${target.id}`, { payload: { isDefault: true } }),
        call('PATCH', `/api/personas/${sibling.id}`, { payload: { isDefault: true } }),
      ]);

      for (const reply of replies) {
        expect([200, 204, 404], `round ${String(round)}: ${reply.body}`).toContain(reply.status);
      }
      expect(replies[1].status).toBe(204);
      const leftover = await seedClient.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM personas WHERE deleted_at IS NOT NULL AND is_default');
      expect(leftover.rows[0]?.count).toBe('0');
      expect(defaultsOf(await listPersonas()).length).toBeLessThanOrEqual(1);
    }
  });

  it('20개 동시 이름 변경 PATCH는 모두 200이고 마지막 상태가 유효하다', async () => {
    const created = await createPersona({ name: 'origin', isDefault: true });

    const replies = await Promise.all(
      Array.from({ length: 20 }, (_unused, index) => call('PATCH', `/api/personas/${created.id}`, { payload: { name: `renamed-${String(index)}` } })),
    );

    expect(replies.every((reply) => reply.status === 200)).toBe(true);
    const items = await listPersonas();
    expect(items).toHaveLength(1);
    expect(items[0]?.name).toMatch(/^renamed-\d+$/);
    expect(items[0]?.isDefault).toBe(true);
  });
});

describe('AC2.5 soft delete', () => {
  it('DELETE는 204(본문 없음)이고 deleted_at이 채워지며 is_default가 내려가고 목록에서 사라진다', async () => {
    const created = await createPersona({ name: '삭제 대상', isDefault: true });

    const reply = await call('DELETE', `/api/personas/${created.id}`, { headers: BODYLESS_HEADERS });

    expect(reply.status).toBe(204);
    expect(reply.body).toBe('');
    const row = await seedClient.pool.query<{ deleted_at: Date | null; is_default: boolean }>('SELECT deleted_at, is_default FROM personas WHERE id = $1', [created.id]);
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0]?.deleted_at).toBeInstanceOf(Date);
    expect(row.rows[0]?.is_default).toBe(false);
    expect(await listPersonas()).toEqual([]);
  });

  it('이 페르소나를 쓰던 대화의 persona_id는 NULL이 된다 (삭제된 대화 포함, 다른 페르소나의 대화는 유지)', async () => {
    const target = await createPersona({ name: '대상' });
    const other = await createPersona({ name: '다른' });
    const live = await insertSession(target.id);
    const deletedSession = await insertSession(target.id, { sessionDeleted: true });
    const unrelated = await insertSession(other.id);

    const reply = await call('DELETE', `/api/personas/${target.id}`, { headers: BODYLESS_HEADERS });

    expect(reply.status).toBe(204);
    const rows = await seedClient.pool.query<{ id: string; persona_id: string | null }>('SELECT id, persona_id FROM chat_sessions');
    const byId = new Map(rows.rows.map((row) => [row.id, row.persona_id]));
    expect(byId.get(live)).toBeNull();
    expect(byId.get(deletedSession)).toBeNull();
    expect(byId.get(unrelated)).toBe(other.id);
  });

  it('sessionCount는 삭제되지 않은 캐릭터의 삭제되지 않은 대화만 센다', async () => {
    const persona = await createPersona({ name: '대상' });
    await insertSession(persona.id);
    await insertSession(persona.id);
    await insertSession(persona.id, { sessionDeleted: true });
    await insertSession(persona.id, { characterDeleted: true });

    const patch = await call('PATCH', `/api/personas/${persona.id}`, { payload: { name: '대상 2' } });

    expect((await listPersonas())[0]?.sessionCount).toBe(2);
    expect(PersonaSchema.parse(json(patch)).sessionCount).toBe(2);
  });

  it('삭제된 페르소나에 대한 PATCH, DELETE는 404다', async () => {
    const created = await createPersona({ name: '삭제 대상' });
    await call('DELETE', `/api/personas/${created.id}`, { headers: BODYLESS_HEADERS });

    const patch = await call('PATCH', `/api/personas/${created.id}`, { payload: { name: 'x', isDefault: true } });
    const again = await call('DELETE', `/api/personas/${created.id}`, { headers: BODYLESS_HEADERS });

    expect(patch.status).toBe(404);
    expect(again.status).toBe(404);
    expect(await listPersonas()).toEqual([]);
  });

  it('기본 페르소나를 삭제하면 기본이 없는 상태가 되고 다른 페르소나를 새로 기본으로 지정할 수 있다', async () => {
    const defaultPersona = await createPersona({ name: '기본', isDefault: true });
    const other = await createPersona({ name: '다른' });

    await call('DELETE', `/api/personas/${defaultPersona.id}`, { headers: BODYLESS_HEADERS });
    expect((await listPersonas()).some((item) => item.isDefault)).toBe(false);

    const reply = await call('PATCH', `/api/personas/${other.id}`, { payload: { isDefault: true } });
    expect(reply.status).toBe(200);
    expect((await listPersonas()).filter((item) => item.isDefault).map((item) => item.id)).toEqual([other.id]);
  });
});
