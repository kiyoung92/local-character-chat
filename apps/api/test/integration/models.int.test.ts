import path from 'node:path';

import { loadModelsConfig } from '@lcc/adapters';
import { ModelListResponseSchema } from '@lcc/shared';
import type { ModelListResponse } from '@lcc/shared';
import { OllamaStub, getFreePort } from '@lcc/testing';
import type { OllamaStubMode } from '@lcc/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { WORKSPACE_ROOT, buildEnv, silentLogger } from '../support.js';

// GET /api/models 종단 간 검증: createApp + OllamaStub(실제 HTTP). Postgres/Kafka 연결은 필요 없다 (지연 연결).
// AC19(up / 모델 미설치), AC20(hang/refused/500/invalid JSON -> installed null, HEALTH_TIMEOUT_MS 안에 응답)

const ALLOWED_HOST = '127.0.0.1:3000';
const HEALTH_TIMEOUT_MS = 200;
// HEALTH_TIMEOUT_MS + 여유 시간(250ms) + 테스트 환경 여유
const RESPONSE_BUDGET_MS = 1_500;
const PROFILE_IDS = ['qwen3-8b', 'exaone-3.5-7.8b', 'mistral-nemo-12b', 'gemma3-12b', 'qwen3-4b', 'bge-m3'];

let stub: OllamaStub;
const apps: NestFastifyApplication[] = [];

beforeAll(async () => {
  stub = await OllamaStub.start({ mode: 'ok' });
});

afterAll(async () => {
  await stub.close();
});

afterEach(async () => {
  stub.setMode('ok');
  stub.requests.length = 0;
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function startApi(ollamaUrl: string = stub.url, healthTimeoutMs = HEALTH_TIMEOUT_MS): Promise<NestFastifyApplication> {
  const models = await loadModelsConfig(path.join(WORKSPACE_ROOT, 'config', 'models.yaml'));
  if (!models.ok) {
    throw new Error(models.error.message);
  }
  const env = buildEnv({ OLLAMA_BASE_URL: ollamaUrl, HEALTH_TIMEOUT_MS: String(healthTimeoutMs) });
  const app = await createApp({ env, models: models.value, logger: silentLogger() });
  app.useLogger(false);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  apps.push(app);
  return app;
}

interface ModelsResult {
  readonly status: number;
  readonly body: ModelListResponse;
  readonly raw: string;
  readonly elapsedMs: number;
}

async function getModels(app: NestFastifyApplication): Promise<ModelsResult> {
  const started = performance.now();
  const response = await app.inject({ method: 'GET', url: '/api/models', headers: { host: ALLOWED_HOST } });
  const elapsedMs = performance.now() - started;
  return { status: response.statusCode, body: ModelListResponseSchema.parse(JSON.parse(response.body)), raw: response.body, elapsedMs };
}

function installedOf(result: ModelsResult): Record<string, boolean | null> {
  return Object.fromEntries(result.body.items.map((item) => [item.profileId, item.installed]));
}

describe('AC19: Ollama 정상', () => {
  it('스텁의 설치 목록(qwen3:8b, bge-m3)으로 installed/isDefault/purposes를 채운다', async () => {
    const app = await startApi();

    const result = await getModels(app);

    expect(result.status).toBe(200);
    expect(result.body.ollama).toEqual({ status: 'up' });
    expect(result.body.defaultChatProfileId).toBe('qwen3-8b');
    expect(result.body.items.map((item) => item.profileId)).toEqual(PROFILE_IDS);
    expect(installedOf(result)).toEqual({
      'qwen3-8b': true,
      'exaone-3.5-7.8b': false,
      'mistral-nemo-12b': false,
      'gemma3-12b': false,
      'qwen3-4b': false,
      'bge-m3': true,
    });
    expect(result.body.items.filter((item) => item.isDefault).map((item) => item.profileId)).toEqual(['qwen3-8b', 'bge-m3']);
    expect(result.body.items.find((item) => item.profileId === 'mistral-nemo-12b')?.purposes).toEqual(['chat']);
    expect(result.body.items.find((item) => item.profileId === 'qwen3-8b')?.purposes).toEqual(['chat', 'summarize']);
    expect(result.body.items.find((item) => item.profileId === 'bge-m3')?.purposes).toEqual([]);
    expect(result.body.items.map((item) => item.kind)).not.toContain('image');
  });

  it('요청 경로는 /api/tags 하나뿐이다 (/api/version, 생성 엔드포인트 호출 없음)', async () => {
    const app = await startApi();

    await getModels(app);

    expect(stub.requests).toEqual([{ method: 'GET', path: '/api/tags' }]);
  });

  it('설치 목록이 바뀌면 다음 요청에 반영된다 (캐시 없음)', async () => {
    const app = await startApi();
    expect(installedOf(await getModels(app))['gemma3-12b']).toBe(false);

    stub.setInstalledModels(['qwen3:8b', 'gemma3:12b', 'bge-m3:latest']);

    expect(installedOf(await getModels(app))['gemma3-12b']).toBe(true);
  });

  it('요청한 모델이 하나도 설치되어 있지 않으면(missing-model) up이고 모든 installed가 false다', async () => {
    stub.setMode('missing-model');
    const app = await startApi();

    const result = await getModels(app);

    expect(result.status).toBe(200);
    expect(result.body.ollama).toEqual({ status: 'up' });
    expect(result.body.items.every((item) => item.installed === false)).toBe(true);
  });
});

describe('AC20: Ollama 장애 (200, down, installed null, 시간 제한)', () => {
  function expectDown(result: ModelsResult): void {
    expect(result.status).toBe(200);
    expect(result.body.ollama).toEqual({ status: 'down' });
    expect(result.body.defaultChatProfileId).toBe('qwen3-8b');
    expect(result.body.items.map((item) => item.profileId)).toEqual(PROFILE_IDS);
    expect(result.body.items.every((item) => item.installed === null)).toBe(true);
  }

  it.each<readonly [string, OllamaStubMode]>([
    ['HTTP 500', 'http-500'],
    ['잘못된 JSON', 'invalid-json'],
  ])('스텁이 %s를 돌려주면 down이고 모든 installed가 null이다', async (_label, mode) => {
    stub.setMode(mode);
    const app = await startApi();

    const result = await getModels(app);

    expectDown(result);
    expect(result.elapsedMs).toBeLessThan(RESPONSE_BUDGET_MS);
  });

  it('스텁이 응답하지 않으면(hang) HEALTH_TIMEOUT_MS=200 안에 down으로 답하고 1.5초를 넘지 않는다', async () => {
    stub.setMode('hang');
    const app = await startApi();

    const result = await getModels(app);

    expectDown(result);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(HEALTH_TIMEOUT_MS - 20);
    expect(result.elapsedMs).toBeLessThan(RESPONSE_BUDGET_MS);
    expect(stub.requests).toEqual([{ method: 'GET', path: '/api/tags' }]);
  });

  it('연결 거부(아무도 듣지 않는 포트)는 down이고 빠르게 답한다', async () => {
    const closedPort = await getFreePort();
    const app = await startApi(`http://127.0.0.1:${String(closedPort)}`);

    const result = await getModels(app);

    expectDown(result);
    expect(result.elapsedMs).toBeLessThan(RESPONSE_BUDGET_MS);
    expect(result.raw).not.toContain(String(closedPort));
  });

  it('장애에서 복구되면 다음 요청은 다시 up이다 (장애 상태를 캐시하지 않는다)', async () => {
    stub.setMode('http-500');
    const app = await startApi();
    expectDown(await getModels(app));

    stub.setMode('ok');
    const recovered = await getModels(app);

    expect(recovered.body.ollama).toEqual({ status: 'up' });
    expect(installedOf(recovered)['qwen3-8b']).toBe(true);
  });

  it('hang 중에도 동시 요청 여러 개가 각자 제한 시간 안에 down으로 답한다', async () => {
    stub.setMode('hang');
    const app = await startApi();

    const results = await Promise.all(Array.from({ length: 5 }, () => getModels(app)));

    for (const result of results) {
      expectDown(result);
      expect(result.elapsedMs).toBeLessThan(RESPONSE_BUDGET_MS);
    }
  });
});

describe('접근 제어', () => {
  it('허용되지 않은 Host는 421이고 스텁에 요청하지 않는다', async () => {
    const app = await startApi();

    const response = await app.inject({ method: 'GET', url: '/api/models', headers: { host: 'evil.example' } });

    expect(response.statusCode).toBe(421);
    expect(stub.requests).toEqual([]);
  });
});
