import { existsSync } from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';

import { loadModelsConfig } from '@lcc/adapters';
import { computePromptHash, createDbClient, runMigrations, seedLocalUser } from '@lcc/db';
import type { DbClient } from '@lcc/db';
import {
  ApiErrorSchema,
  CharacterListResponseSchema,
  CharacterSchema,
  CharacterTokenEstimateSchema,
  LOCAL_USER_ID,
  PersonaListResponseSchema,
  PersonaSchema,
} from '@lcc/shared';
import type { Character, CharacterSummary } from '@lcc/shared';
import { startPostgres } from '@lcc/testing';
import type { PostgresTestContainer } from '@lcc/testing';
import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { API_BODY_LIMIT_BYTES, createApp } from '../../src/app.factory.js';
import { WORKSPACE_ROOT, buildEnv, silentLogger } from '../support.js';

// /api/characters 종단 간 검증: createApp(mutation guard, 4 MiB 본문 상한 포함) + 실제 Postgres(마이그레이션 + local 사용자 시드)
// AC1~AC5, AC7~AC14, Body, Logs, T3(부팅 경고 1회), T10(최악 크기 추정 지연)

let postgres: PostgresTestContainer;
let app: NestFastifyApplication;
let seedClient: DbClient;
let modelsPath: string;

const HOST = '127.0.0.1:3000';
const ORIGIN = 'http://127.0.0.1:3000';
const EVIL_ORIGIN = 'http://evil.example';
const JSON_HEADERS = { host: HOST, origin: ORIGIN, 'content-type': 'application/json' } as const;
const BODYLESS_HEADERS = { host: HOST, origin: ORIGIN } as const;
const DISALLOWED = '사용할 수 없는 문자가 포함되어 있습니다.';

async function bootApp(
  overrides: Record<string, string> = {},
  logger: ReturnType<typeof silentLogger> = silentLogger(),
): Promise<NestFastifyApplication> {
  const models = await loadModelsConfig(modelsPath);
  if (!models.ok) {
    throw new Error(models.error.message);
  }
  // Kafka/Ollama는 연결할 수 없는 기본 주소다. 이 테스트의 요청은 프로브에 도달하지 않는다.
  const env = buildEnv({ DATABASE_URL: postgres.url, HEALTH_TIMEOUT_MS: '500', ...overrides });
  const created = await createApp({ env, models: models.value, logger });
  created.useLogger(false);
  await created.init();
  await created.getHttpAdapter().getInstance().ready();
  return created;
}

beforeAll(async () => {
  postgres = await startPostgres();
  seedClient = createDbClient(postgres.url, { max: 4, applicationName: 'lcc-api-test-seed' });
  await runMigrations(seedClient.db);
  await seedLocalUser(seedClient.db);
  modelsPath = path.join(WORKSPACE_ROOT, 'config', 'models.yaml');
  app = await bootApp();
});

afterAll(async () => {
  await app.close();
  await seedClient.close();
  await postgres.container.stop();
});

beforeEach(async () => {
  await seedClient.pool.query('TRUNCATE personas, characters CASCADE');
});

interface Reply {
  readonly status: number;
  readonly body: string;
  readonly contentType: string;
}

async function callOn(
  target: NestFastifyApplication,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  options: { readonly headers?: Record<string, string>; readonly payload?: Record<string, unknown> | string } = {},
): Promise<Reply> {
  const response = await target.inject({
    method,
    url,
    headers: options.headers ?? (options.payload === undefined ? BODYLESS_HEADERS : JSON_HEADERS),
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  });
  return { status: response.statusCode, body: response.body, contentType: String(response.headers['content-type']) };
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
    greeting: '예시 첫 인사',
    alternateGreetings: ['예시 대체 인사'],
    exampleDialogs: ['{{user}}: 안녕\n{{char}}: 반가워요'],
    systemPrompt: '예시 시스템 프롬프트',
    postHistoryInstructions: '예시 지시',
    lang: 'ko',
    ...overrides,
  };
}

async function createCharacter(payload: Record<string, unknown>): Promise<Character> {
  const reply = await call('POST', '/api/characters', { payload });
  expect(reply.status, reply.body).toBe(201);
  return CharacterSchema.parse(json(reply));
}

async function publish(id: string, baseVersionNo: number, overrides: Record<string, unknown> = {}): Promise<Reply> {
  return call('POST', `/api/characters/${id}/versions`, { payload: { baseVersionNo, ...content(overrides) } });
}

async function listCharacters(): Promise<readonly CharacterSummary[]> {
  const reply = await call('GET', '/api/characters', { headers: { host: HOST } });
  expect(reply.status, reply.body).toBe(200);
  return CharacterListResponseSchema.parse(json(reply)).items;
}

async function getCharacter(id: string): Promise<Reply> {
  return call('GET', `/api/characters/${id}`, { headers: { host: HOST } });
}

interface VersionRow {
  readonly id: string;
  readonly version_no: number;
  readonly lang: string;
  readonly description: string;
  readonly prompt_hash: string;
  readonly created_at: Date;
}

async function versionRows(characterId: string): Promise<readonly VersionRow[]> {
  const result = await seedClient.pool.query<VersionRow>(
    'SELECT id, version_no, lang, description, prompt_hash, created_at FROM character_versions WHERE character_id = $1 ORDER BY version_no',
    [characterId],
  );
  return result.rows;
}

async function currentVersionId(characterId: string): Promise<string | null> {
  const result = await seedClient.pool.query<{ current_version_id: string | null }>('SELECT current_version_id FROM characters WHERE id = $1', [characterId]);
  return result.rows[0]?.current_version_id ?? null;
}

// DB 상태 스냅샷 ("DB 변경 없음" 검증용)
async function dbSnapshot(): Promise<string> {
  const characters = await seedClient.pool.query('SELECT id, name, current_version_id, updated_at, deleted_at FROM characters ORDER BY id');
  const versions = await seedClient.pool.query('SELECT id, character_id, version_no, prompt_hash FROM character_versions ORDER BY id');
  return JSON.stringify({ characters: characters.rows, versions: versions.rows });
}

async function insertSession(characterId: string, versionId: string, options: { readonly deleted?: boolean; readonly personaId?: string } = {}): Promise<string> {
  const result = await seedClient.pool.query<{ id: string }>(
    "INSERT INTO chat_sessions (owner_id, character_id, character_version_id, model_profile_id, persona_id) VALUES ($1, $2, $3, 'qwen3-8b', $4) RETURNING id",
    [LOCAL_USER_ID, characterId, versionId, options.personaId ?? null],
  );
  const id = result.rows[0]?.id;
  if (id === undefined) {
    throw new Error('session insert returned no row');
  }
  if (options.deleted === true) {
    await seedClient.pool.query('UPDATE chat_sessions SET deleted_at = now() WHERE id = $1', [id]);
  }
  return id;
}

describe('AC1 생성', () => {
  it('201과 Character DTO를 돌려주고 캐릭터 1행 + 버전 1 1행 + current_version_id를 만든다 (lang 기본 ko)', async () => {
    const reply = await call('POST', '/api/characters', { payload: { name: '  예시 캐릭터  ' } });

    expect(reply.status).toBe(201);
    expect(reply.contentType).toContain('application/json');
    const character = CharacterSchema.parse(json(reply));
    expect(character).toMatchObject({ name: '예시 캐릭터', sessionCount: 0 });
    expect(character.currentVersion).toMatchObject({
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
    });
    const row = await seedClient.pool.query<{ visibility: string; current_version_id: string; owner_id: string }>(
      'SELECT visibility, current_version_id, owner_id FROM characters WHERE id = $1',
      [character.id],
    );
    expect(row.rows[0]).toEqual({ visibility: 'private', current_version_id: character.currentVersion.id, owner_id: LOCAL_USER_ID });
    expect(await versionRows(character.id)).toHaveLength(1);
    expect(await getCharacter(character.id)).toMatchObject({ status: 200 });
  });

  it('전체 필드를 저장하고 prompt_hash가 계산된다 (AC13)', async () => {
    const character = await createCharacter({ name: '예시', ...content({ lang: 'ja' }) });

    expect(character.currentVersion).toMatchObject(content({ lang: 'ja' }));
    const [version] = await versionRows(character.id);
    expect(version?.prompt_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(version?.prompt_hash).toBe(
      computePromptHash({
        description: '예시 설명',
        personality: '예시 성격',
        scenario: '예시 시나리오',
        greeting: '예시 첫 인사',
        alternateGreetings: ['예시 대체 인사'],
        exampleDialogs: ['{{user}}: 안녕\n{{char}}: 반가워요'],
        systemPrompt: '예시 시스템 프롬프트',
        postHistoryInstructions: '예시 지시',
        lang: 'ja',
      }),
    );
  });

  it('응답/DB에 응답 계약 밖 필드(promptHash, creatorNotes 등)가 노출되지 않는다', async () => {
    const reply = await call('POST', '/api/characters', { payload: { name: 'a' } });

    for (const key of ['promptHash', 'prompt_hash', 'creatorNotes', 'sourceCard', 'visibility', 'ownerId']) {
      expect(reply.body).not.toContain(key);
    }
  });
});

describe('종단 간 흐름: 생성 -> 조회 -> 이름 변경 -> 발행 -> 삭제 -> 404', () => {
  it('각 단계의 상태와 DB 결과가 일치한다', async () => {
    const created = await createCharacter({ name: '흐름 캐릭터', description: '처음 설명' });

    const got = CharacterSchema.parse(json(await getCharacter(created.id)));
    expect(got).toEqual(created);

    const renamed = await call('PATCH', `/api/characters/${created.id}`, { payload: { name: '  개명  ' } });
    expect(renamed.status).toBe(200);
    const renamedBody = CharacterSchema.parse(json(renamed));
    expect(renamedBody.name).toBe('개명');
    expect(renamedBody.currentVersion).toEqual(created.currentVersion);
    expect(await versionRows(created.id)).toHaveLength(1);

    const published = await publish(created.id, 1, { description: '새 설명', lang: 'en' });
    expect(published.status).toBe(201);
    const publishedBody = CharacterSchema.parse(json(published));
    expect(publishedBody.name).toBe('개명');
    expect(publishedBody.currentVersion).toMatchObject({ versionNo: 2, description: '새 설명', lang: 'en' });
    expect(await currentVersionId(created.id)).toBe(publishedBody.currentVersion.id);

    const removed = await call('DELETE', `/api/characters/${created.id}`);
    expect(removed.status).toBe(204);
    expect(removed.body).toBe('');

    for (const reply of [
      await getCharacter(created.id),
      await call('PATCH', `/api/characters/${created.id}`, { payload: { name: 'x' } }),
      await call('DELETE', `/api/characters/${created.id}`),
      await publish(created.id, 2),
    ]) {
      expect(reply.status, reply.body).toBe(404);
      expect(JSON.parse(reply.body)).toEqual({ error: { code: 'NOT_FOUND', message: 'Character not found' } });
    }
    expect(await listCharacters()).toEqual([]);
    // 버전 행은 삭제하지 않는다
    expect(await versionRows(created.id)).toHaveLength(2);
  });
});

describe('AC3 / AC4 발행', () => {
  it('base가 현재 버전과 같으면 201, 새 버전 base+1, 이전 행은 그대로이며 updated_at이 증가한다', async () => {
    const created = await createCharacter({ name: '발행 대상', ...content() });
    const [v1Before] = await versionRows(created.id);

    const reply = await publish(created.id, 1, { description: '두 번째 설명' });

    expect(reply.status).toBe(201);
    const body = CharacterSchema.parse(json(reply));
    expect(body.currentVersion.versionNo).toBe(2);
    expect(new Date(body.updatedAt).getTime()).toBeGreaterThan(new Date(created.updatedAt).getTime());
    const versions = await versionRows(created.id);
    expect(versions.map((v) => v.version_no)).toEqual([1, 2]);
    expect(versions[0]).toEqual(v1Before);
    expect(versions[1]?.prompt_hash).not.toBe(versions[0]?.prompt_hash);
    expect(await currentVersionId(created.id)).toBe(body.currentVersion.id);
  });

  it('낡거나 앞선 baseVersionNo는 409 CONFLICT "Character version is out of date"이고 아무것도 저장하지 않는다', async () => {
    const created = await createCharacter({ name: '충돌 대상' });
    expect((await publish(created.id, 1)).status).toBe(201);
    const before = await dbSnapshot();

    for (const base of [1, 3, 99]) {
      const reply = await publish(created.id, base, { description: '충돌' });
      expect(reply.status, String(base)).toBe(409);
      expect(JSON.parse(reply.body)).toEqual({ error: { code: 'CONFLICT', message: 'Character version is out of date' } });
    }

    expect(await dbSnapshot()).toBe(before);
  });

  it.each([
    ['누락', undefined],
    ['0', 0],
    ['소수', 1.5],
    ['문자열', '1'],
  ])('baseVersionNo가 %s이면 400이고 경로 baseVersionNo다 (AC6)', async (_label, baseVersionNo) => {
    const created = await createCharacter({ name: '검증 대상' });
    const before = await dbSnapshot();

    const reply = await call('POST', `/api/characters/${created.id}/versions`, {
      payload: baseVersionNo === undefined ? content() : { baseVersionNo, ...content() },
    });

    expect(reply.status).toBe(400);
    expect(errorOf(reply).details).toEqual([{ path: 'baseVersionNo', message: '기준 버전 번호가 필요합니다.' }]);
    expect(await dbSnapshot()).toBe(before);
  });

  it('PATCH 뒤에도 같은 base로 발행할 수 있다 (이름 변경은 버전을 바꾸지 않는다)', async () => {
    const created = await createCharacter({ name: '원래' });
    await call('PATCH', `/api/characters/${created.id}`, { payload: { name: '바뀜' } });

    const reply = await publish(created.id, 1);

    expect(reply.status).toBe(201);
  });
});

describe('AC5 20개 병렬 발행', () => {
  it('같은 base로 20개를 동시에 보내면 정확히 201 하나와 409 열아홉 개이고 500이 없으며 버전 번호가 이어진다', async () => {
    const created = await createCharacter({ name: '병렬 대상' });

    const replies = await Promise.all(Array.from({ length: 20 }, (_unused, index) => publish(created.id, 1, { description: `병렬 ${String(index)}` })));

    const statuses = replies.map((reply) => reply.status);
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(19);
    expect(statuses.some((status) => status >= 500)).toBe(false);
    for (const reply of replies.filter((candidate) => candidate.status === 409)) {
      expect(JSON.parse(reply.body)).toEqual({ error: { code: 'CONFLICT', message: 'Character version is out of date' } });
    }
    const versions = await versionRows(created.id);
    expect(versions.map((v) => v.version_no)).toEqual([1, 2]);
    const winner = replies.find((reply) => reply.status === 201);
    expect(await currentVersionId(created.id)).toBe(winner === undefined ? null : CharacterSchema.parse(json(winner)).currentVersion.id);
  });
});

describe('AC7 이름 변경 (PATCH)', () => {
  it('200과 새 이름을 돌려주고 버전을 만들지 않으며 updated_at이 증가한다', async () => {
    const created = await createCharacter({ name: '원래 이름' });

    const reply = await call('PATCH', `/api/characters/${created.id}`, { payload: { name: '새 이름' } });

    expect(reply.status).toBe(200);
    const body = CharacterSchema.parse(json(reply));
    expect(body.name).toBe('새 이름');
    expect(new Date(body.updatedAt).getTime()).toBeGreaterThan(new Date(created.updatedAt).getTime());
    expect(await versionRows(created.id)).toHaveLength(1);
  });

  it('빈 본문은 400 "변경할 항목이 없습니다."이고 버전 필드는 400 알 수 없는 키다', async () => {
    const created = await createCharacter({ name: '원래' });
    const before = await dbSnapshot();

    const empty = await call('PATCH', `/api/characters/${created.id}`, { payload: {} });
    const versionField = await call('PATCH', `/api/characters/${created.id}`, { payload: { name: 'a', description: '몰래 변경' } });
    const base = await call('PATCH', `/api/characters/${created.id}`, { payload: { baseVersionNo: 1 } });

    expect(empty.status).toBe(400);
    expect(errorOf(empty).details).toEqual([{ path: '', message: '변경할 항목이 없습니다.' }]);
    expect(versionField.status).toBe(400);
    expect(base.status).toBe(400);
    expect(await dbSnapshot()).toBe(before);
  });
});

describe('AC8 삭제 (soft delete)', () => {
  it('204 뒤 목록에서 빠지고 모든 작업이 404이며 행(캐릭터, 버전, 대화)은 남는다', async () => {
    const created = await createCharacter({ name: '삭제 대상' });
    const session = await insertSession(created.id, created.currentVersion.id);

    expect((await call('DELETE', `/api/characters/${created.id}`)).status).toBe(204);

    expect(await listCharacters()).toEqual([]);
    expect((await getCharacter(created.id)).status).toBe(404);
    const row = await seedClient.pool.query<{ deleted_at: Date | null }>('SELECT deleted_at FROM characters WHERE id = $1', [created.id]);
    expect(row.rows[0]?.deleted_at).toBeInstanceOf(Date);
    expect(await versionRows(created.id)).toHaveLength(1);
    const sessionRow = await seedClient.pool.query<{ deleted_at: Date | null }>('SELECT deleted_at FROM chat_sessions WHERE id = $1', [session]);
    expect(sessionRow.rows[0]?.deleted_at).toBeNull();
  });

  it('두 번째 삭제는 404이고 존재하지 않는 id도 404다', async () => {
    const created = await createCharacter({ name: '삭제 대상' });
    await call('DELETE', `/api/characters/${created.id}`);

    expect((await call('DELETE', `/api/characters/${created.id}`)).status).toBe(404);
    expect((await call('DELETE', '/api/characters/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('발행과 삭제가 경합해도 500이 없고 발행은 201 또는 404다', async () => {
    for (let round = 0; round < 10; round += 1) {
      const created = await createCharacter({ name: `경합 ${String(round)}` });

      const [published, removed] = await Promise.all([publish(created.id, 1), call('DELETE', `/api/characters/${created.id}`)]);

      expect([201, 404], `round ${String(round)} publish: ${published.body}`).toContain(published.status);
      expect(removed.status).toBe(204);
      expect((await getCharacter(created.id)).status).toBe(404);
    }
  });
});

describe('AC9 / AC10 대화 수와 삭제된 캐릭터의 대화', () => {
  it('상세의 sessionCount는 삭제되지 않은 대화만 센다', async () => {
    const created = await createCharacter({ name: '대화 많은 캐릭터' });
    await insertSession(created.id, created.currentVersion.id);
    await insertSession(created.id, created.currentVersion.id);
    await insertSession(created.id, created.currentVersion.id, { deleted: true });

    const body = CharacterSchema.parse(json(await getCharacter(created.id)));

    expect(body.sessionCount).toBe(2);
  });

  it('캐릭터를 삭제하면 그 대화는 페르소나의 sessionCount에서 빠진다 (chat_sessions 행은 유지)', async () => {
    const personaReply = await call('POST', '/api/personas', { payload: { name: '예시 페르소나' } });
    const persona = PersonaSchema.parse(json(personaReply));
    const kept = await createCharacter({ name: '유지' });
    const doomed = await createCharacter({ name: '삭제될 캐릭터' });
    await insertSession(kept.id, kept.currentVersion.id, { personaId: persona.id });
    await insertSession(doomed.id, doomed.currentVersion.id, { personaId: persona.id });
    const countOf = async (): Promise<number | undefined> => {
      const reply = await call('GET', '/api/personas', { headers: { host: HOST } });
      return PersonaListResponseSchema.parse(json(reply)).items.find((item) => item.id === persona.id)?.sessionCount;
    };
    expect(await countOf()).toBe(2);

    await call('DELETE', `/api/characters/${doomed.id}`);

    expect(await countOf()).toBe(1);
    const rows = await seedClient.pool.query<{ count: string }>('SELECT count(*)::text AS count FROM chat_sessions WHERE deleted_at IS NULL');
    expect(rows.rows[0]?.count).toBe('2');
  });
});

describe('AC11 검증과 NUL/서로게이트 (500 없음, DB 변경 없음)', () => {
  it.each([
    ['빈 이름', { name: '' }, 'name'],
    ['81자 이름', { name: 'a'.repeat(81) }, 'name'],
    ['허용되지 않는 lang', { name: 'a', lang: 'xx' }, 'lang'],
    ['21개 대체 인사', { name: 'a', alternateGreetings: Array.from({ length: 21 }, (_u, i) => `인사 ${String(i)}`) }, 'alternateGreetings'],
    ['공백 대체 인사 항목', { name: 'a', alternateGreetings: ['가', '나', ' '] }, 'alternateGreetings.2'],
    ['알 수 없는 키 creatorNotes', { name: 'a', creatorNotes: 'x' }, ''],
    ['알 수 없는 키 sourceCard', { name: 'a', sourceCard: {} }, ''],
    ['알 수 없는 키 tags', { name: 'a', tags: ['x'] }, ''],
    ['알 수 없는 키 visibility', { name: 'a', visibility: 'public' }, ''],
    ['알 수 없는 키 avatar', { name: 'a', avatar: 'x' }, ''],
  ])('생성 %s는 400이고 경로 %j를 담으며 DB가 바뀌지 않는다', async (_label, payload, detailPath) => {
    const reply = await call('POST', '/api/characters', { payload });

    expect(reply.status).toBe(400);
    expect(errorOf(reply).details?.map((detail) => detail.path)).toContain(detailPath);
    expect(await dbSnapshot()).toBe(JSON.stringify({ characters: [], versions: [] }));
  });

  it.each([
    ['이름', { name: 'a\u0000' }, 'name'],
    ['설명', { name: 'a', description: 'x\u0000y' }, 'description'],
    ['시스템 프롬프트', { name: 'a', systemPrompt: '\u0000' }, 'systemPrompt'],
    ['대체 인사 항목', { name: 'a', alternateGreetings: ['ok', 'b\u0000'] }, 'alternateGreetings.1'],
    ['예시 대화 항목', { name: 'a', exampleDialogs: ['\u0000'] }, 'exampleDialogs.0'],
  ])('생성: %s의 NUL은 500이 아니라 400이다', async (_label, payload, detailPath) => {
    const reply = await call('POST', '/api/characters', { payload });

    expect(reply.status).toBe(400);
    expect(errorOf(reply).details).toContainEqual({ path: detailPath, message: DISALLOWED });
    expect(await listCharacters()).toEqual([]);
  });

  it('생성: 짝 없는 서로게이트(JSON \\ud800)는 500이 아니라 400이다', async () => {
    const reply = await call('POST', '/api/characters', { payload: '{"name":"a","description":"x\\ud800y"}' });

    expect(reply.status).toBe(400);
    expect(errorOf(reply).details).toContainEqual({ path: 'description', message: DISALLOWED });
    expect(await listCharacters()).toEqual([]);
  });

  it('발행/이름 변경에서도 NUL은 400이고 기존 데이터가 유지된다', async () => {
    const created = await createCharacter({ name: '유지 대상' });
    const before = await dbSnapshot();

    const nulName = await call('PATCH', `/api/characters/${created.id}`, { payload: { name: 'a\u0000' } });
    const nulContent = await publish(created.id, 1, { exampleDialogs: ['ok', 'a\u0000'] });

    expect(nulName.status).toBe(400);
    expect(nulContent.status).toBe(400);
    expect(await dbSnapshot()).toBe(before);
  });

  it('잘못된 id는 400이다', async () => {
    for (const reply of [
      await getCharacter('not-a-uuid'),
      await call('PATCH', '/api/characters/not-a-uuid', { payload: { name: 'a' } }),
      await call('DELETE', '/api/characters/not-a-uuid'),
      await publish('not-a-uuid', 1),
    ]) {
      expect(reply.status).toBe(400);
    }
  });

  it('유니코드, 이모지, 앞뒤 공백, 줄바꿈이 저장/조회에서 그대로 보존된다', async () => {
    const created = await createCharacter({
      name: '😀 이름',
      description: '  앞뒤 공백\n줄바꿈 😀 \\ "인용"  ',
      alternateGreetings: ['こんにちは', '😀'],
      lang: 'ja',
    });

    const got = CharacterSchema.parse(json(await getCharacter(created.id)));

    expect(got.name).toBe('😀 이름');
    expect(got.currentVersion.description).toBe('  앞뒤 공백\n줄바꿈 😀 \\ "인용"  ');
    expect(got.currentVersion.alternateGreetings).toEqual(['こんにちは', '😀']);
  });
});

describe('AC12 변경 요청 가드', () => {
  it.each([
    ['POST /characters', 'POST', () => '/api/characters', { name: 'evil' }],
    ['PATCH /characters/:id', 'PATCH', (id: string) => `/api/characters/${id}`, { name: 'evil' }],
    ['DELETE /characters/:id', 'DELETE', (id: string) => `/api/characters/${id}`, undefined],
    ['POST /characters/:id/versions', 'POST', (id: string) => `/api/characters/${id}/versions`, { baseVersionNo: 1, ...content() }],
    ['POST /characters/token-estimate', 'POST', () => '/api/characters/token-estimate', { description: 'a' }],
  ] as const)('%s: 교차 출처 Origin은 403 FORBIDDEN이고 DB가 바뀌지 않는다', async (_label, method, urlOf, payload) => {
    const existing = await createCharacter({ name: '기존' });
    const before = await dbSnapshot();

    const reply = await call(method, urlOf(existing.id), {
      headers: { host: HOST, origin: EVIL_ORIGIN, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(payload === undefined ? {} : { payload }),
    });

    expect(reply.status).toBe(403);
    expect(errorOf(reply)).toEqual({ code: 'FORBIDDEN', message: 'Cross-site request rejected' });
    expect(await dbSnapshot()).toBe(before);
  });

  it('text/plain 본문은 415 UNSUPPORTED_MEDIA_TYPE이고 DB가 바뀌지 않는다', async () => {
    const existing = await createCharacter({ name: '기존' });
    const before = await dbSnapshot();

    for (const [method, url] of [
      ['POST', '/api/characters'],
      ['PATCH', `/api/characters/${existing.id}`],
      ['POST', `/api/characters/${existing.id}/versions`],
      ['POST', '/api/characters/token-estimate'],
    ] as const) {
      const reply = await call(method, url, { headers: { host: HOST, origin: ORIGIN, 'content-type': 'text/plain' }, payload: 'name=example' });
      expect(reply.status, `${method} ${url}`).toBe(415);
    }

    expect(await dbSnapshot()).toBe(before);
  });
});

describe('AC14 목록과 정렬', () => {
  it('삭제되지 않은 캐릭터만 updated_at 내림차순으로 담고 발행/이름 변경이 맨 위로 올린다', async () => {
    const first = await createCharacter({ name: '첫째' });
    const second = await createCharacter({ name: '둘째' });
    const third = await createCharacter({ name: '셋째' });
    const gone = await createCharacter({ name: '삭제됨' });
    await call('DELETE', `/api/characters/${gone.id}`);
    expect((await listCharacters()).map((item) => item.id)).toEqual([third.id, second.id, first.id]);

    await publish(first.id, 1, { description: '갱신' });
    expect((await listCharacters()).map((item) => item.id)).toEqual([first.id, third.id, second.id]);

    await call('PATCH', `/api/characters/${second.id}`, { payload: { name: '둘째 개명' } });
    expect((await listCharacters()).map((item) => item.id)).toEqual([second.id, first.id, third.id]);
  });

  it('항목은 요약 형식이고 설명은 앞 200자 미리보기다', async () => {
    const created = await createCharacter({ name: '긴 설명', description: 'ㄱ'.repeat(450), lang: 'en' });
    await publish(created.id, 1, { description: '나'.repeat(450), lang: 'ja' });

    const [item] = await listCharacters();

    expect(item).toMatchObject({ id: created.id, name: '긴 설명', lang: 'ja', versionNo: 2, descriptionPreview: '나'.repeat(200) });
  });

  it('updated_at이 같으면 id 오름차순이다', async () => {
    const created = [await createCharacter({ name: 'a' }), await createCharacter({ name: 'b' }), await createCharacter({ name: 'c' })];
    await seedClient.pool.query("UPDATE characters SET updated_at = '2026-01-01T00:00:00Z'");

    expect((await listCharacters()).map((item) => item.id)).toEqual(created.map((item) => item.id).sort());
  });

  it('목록 응답은 공유 스키마를 만족하고 빈 목록도 정상이다', async () => {
    expect(await listCharacters()).toEqual([]);
  });
});

describe('Body 상한 (실제 DB 저장)', () => {
  it('모든 필드가 한도인 최악 크기 본문(한글, 1 MiB 초과)을 생성하고 발행할 수 있다', async () => {
    const worst = {
      name: '가'.repeat(80),
      description: '가'.repeat(20_000),
      personality: '나'.repeat(10_000),
      scenario: '다'.repeat(10_000),
      greeting: '라'.repeat(10_000),
      alternateGreetings: Array.from({ length: 20 }, () => '마'.repeat(10_000)),
      exampleDialogs: Array.from({ length: 30 }, () => '바'.repeat(10_000)),
      systemPrompt: '사'.repeat(10_000),
      postHistoryInstructions: '아'.repeat(5_000),
      lang: 'ja',
    };
    expect(Buffer.byteLength(JSON.stringify(worst))).toBeGreaterThan(1024 * 1024);

    const created = await call('POST', '/api/characters', { payload: JSON.stringify(worst) });

    expect(created.status, created.body.slice(0, 200)).toBe(201);
    const character = CharacterSchema.parse(json(created));
    expect(character.currentVersion.exampleDialogs).toHaveLength(30);
    expect(character.currentVersion.description).toHaveLength(20_000);
    const worstContent = Object.fromEntries(Object.entries(worst).filter(([key]) => key !== 'name'));
    const published = await call('POST', `/api/characters/${character.id}/versions`, { payload: JSON.stringify({ baseVersionNo: 1, ...worstContent }) });
    expect(published.status, published.body.slice(0, 200)).toBe(201);
    expect((await versionRows(character.id)).map((v) => v.version_no)).toEqual([1, 2]);
  });

  it('4 MiB를 넘는 본문은 413 PAYLOAD_TOO_LARGE이고 DB가 바뀌지 않는다', async () => {
    const payload = JSON.stringify({ name: 'a', description: 'x'.repeat(API_BODY_LIMIT_BYTES + 1) });

    const reply = await call('POST', '/api/characters', { payload });

    expect(reply.status).toBe(413);
    expect(errorOf(reply).code).toBe('PAYLOAD_TOO_LARGE');
    expect(await listCharacters()).toEqual([]);
  });
});

describe('Logs: 5xx 로그에 SQL 파라미터/사용자 입력이 없다', () => {
  it('DB 오류로 500이 나도 로그에는 errName/pgCode/constraint/스택 프레임만 남는다', async () => {
    const marker = 'example-user-input-marker';
    const calls: unknown[][] = [];
    await seedClient.pool.query(`
      CREATE FUNCTION test_forced_character_insert_failure() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.name LIKE 'force-5xx%' THEN RAISE EXCEPTION 'forced failure'; END IF;
        RETURN NEW;
      END $$`);
    await seedClient.pool.query(
      'CREATE TRIGGER test_forced_character_insert_failure BEFORE INSERT ON characters FOR EACH ROW EXECUTE FUNCTION test_forced_character_insert_failure()',
    );
    try {
      Logger.overrideLogger({
        log: (...args: unknown[]) => calls.push(args),
        warn: (...args: unknown[]) => calls.push(args),
        error: (...args: unknown[]) => calls.push(args),
      });

      const reply = await call('POST', '/api/characters', { payload: { name: `force-5xx-${marker}`, description: marker } });

      expect(reply.status).toBe(500);
      expect(JSON.parse(reply.body)).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
      expect(reply.body).not.toContain(marker);
      expect(calls.length).toBeGreaterThan(0);
      const logged = JSON.stringify(calls);
      expect(logged).toContain('errName');
      expect(logged).toContain('P0001');
      expect(logged).not.toContain(marker);
      expect(logged).not.toContain('insert into');
      expect(logged).not.toContain('Failed query');
      expect(logged).not.toContain('"params"');
    } finally {
      Logger.overrideLogger(false);
      await seedClient.pool.query('DROP TRIGGER test_forced_character_insert_failure ON characters');
      await seedClient.pool.query('DROP FUNCTION test_forced_character_insert_failure()');
    }
    expect(await listCharacters()).toEqual([]);
  });
});

describe('토큰 추정 (T1, T3)', () => {
  it('토크나이저 파일이 없으면 휴리스틱으로 200 응답한다 (부팅은 성공)', async () => {
    const reply = await call('POST', '/api/characters/token-estimate', { payload: { description: 'abcd', exampleDialogs: ['가나'] } });

    expect(reply.status).toBe(200);
    expect(CharacterTokenEstimateSchema.parse(json(reply))).toEqual({ tokens: 4, method: 'heuristic', tokenizer: null, budget: 3000 });
  });

  it('greeting 등 블록 ① 밖의 키는 400, 빈 입력은 tokens 0이다', async () => {
    const unknown = await call('POST', '/api/characters/token-estimate', { payload: { greeting: '안녕' } });
    const empty = await call('POST', '/api/characters/token-estimate', { payload: {} });

    expect(unknown.status).toBe(400);
    expect(json(empty)).toEqual({ tokens: 0, method: 'heuristic', tokenizer: null, budget: 3000 });
  });

  it('GET /api/characters/token-estimate는 :id 경로로 가서 400이다', async () => {
    const reply = await call('GET', '/api/characters/token-estimate', { headers: { host: HOST } });

    expect(reply.status).toBe(400);
  });

  it('부팅 시 토크나이저 누락 경고가 정확히 한 번, 워크스페이스 상대 경로로만 남는다', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        lines.push(...chunk.toString('utf8').split('\n').filter((line) => line !== ''));
        callback();
      },
    });
    const logger = pino({ level: 'warn' }, sink);
    const booted = await bootApp({ TOKENIZER_CACHE_DIR: './.cache/lcc-test-nonexistent-tokenizers' }, logger);
    try {
      await callOn(booted, 'POST', '/api/characters/token-estimate', { payload: { description: 'abc' } });
      await callOn(booted, 'POST', '/api/characters/token-estimate', { payload: { description: 'abc' } });
    } finally {
      await booted.close();
    }

    const warnings = lines.map((line): unknown => JSON.parse(line)).filter((entry) => typeof entry === 'object' && entry !== null && 'msg' in entry && entry.msg === 'tokenizer files unavailable; using heuristic token estimate (run make tokenizers)');
    expect(warnings).toHaveLength(1);
    const warning = warnings[0];
    expect(warning).toMatchObject({ level: 40, tokenizer: 'Qwen/Qwen3-8B', reason: 'missing' });
    const dir = typeof warning === 'object' && warning !== null && 'dir' in warning ? String(warning.dir) : '';
    expect(path.isAbsolute(dir)).toBe(false);
    expect(dir.startsWith(path.join('.cache', 'lcc-test-nonexistent-tokenizers', 'Qwen__Qwen3-8B'))).toBe(true);
    expect(lines.join('\n')).not.toContain(WORKSPACE_ROOT);
  });
});

const REAL_TOKENIZER_DIR = path.join(WORKSPACE_ROOT, '.cache', 'tokenizers');
describe.skipIf(!existsSync(REAL_TOKENIZER_DIR))('실제 Qwen3 토크나이저로 부팅한 토큰 추정 (캐시가 있을 때만)', () => {
  it('method tokenizer, tokenizer Qwen/Qwen3-8B이고 최악 크기 본문의 응답 지연이 5초 미만이다 (T10)', async () => {
    const real = await bootApp({ TOKENIZER_CACHE_DIR: REAL_TOKENIZER_DIR });
    try {
      const sentence = '이름은 예시이며 calm and kind 한 성격이다. {{user}}: 안녕 {{char}}: 반가워요\n';
      const field = (length: number): string => sentence.repeat(Math.ceil(length / sentence.length)).slice(0, length);
      const payload = JSON.stringify({
        systemPrompt: field(10_000),
        description: field(20_000),
        personality: field(10_000),
        scenario: field(10_000),
        exampleDialogs: Array.from({ length: 30 }, () => field(10_000)),
      });

      const small = await callOn(real, 'POST', '/api/characters/token-estimate', { payload: { description: 'Hello, world!' } });
      const started = performance.now();
      const reply = await callOn(real, 'POST', '/api/characters/token-estimate', { payload });
      const elapsedMs = performance.now() - started;

      expect(CharacterTokenEstimateSchema.parse(json(small))).toEqual({ tokens: 4, method: 'tokenizer', tokenizer: 'Qwen/Qwen3-8B', budget: 3000 });
      expect(reply.status).toBe(200);
      const body = CharacterTokenEstimateSchema.parse(json(reply));
      expect(body.method).toBe('tokenizer');
      expect(body.tokens).toBeGreaterThan(3000);
      console.info(`[characters.int] worst-case token-estimate HTTP: ${String(payload.length)} bytes -> ${String(body.tokens)} tokens in ${elapsedMs.toFixed(0)} ms`);
      expect(elapsedMs).toBeLessThan(5000);
    } finally {
      await real.close();
    }
  });
});
