import { OllamaHttpClient } from '@lcc/adapters';
import type { FetchLike } from '@lcc/adapters';
import { ApiErrorSchema, ModelListResponseSchema } from '@lcc/shared';
import type { ModelListResponse } from '@lcc/shared';
import type { NestApplicationOptions } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { API_GLOBAL_PREFIX, createApiFastifyAdapter } from '../src/app.factory.js';
import { AppModule } from '../src/app.module.js';
import { registerHostAllowlist } from '../src/common/host-allowlist.js';
import { registerMutationGuard } from '../src/common/mutation-guard.js';
import { OLLAMA_HTTP_CLIENT } from '../src/infra/ollama.module.js';
import { buildRuntimeConfig, silentLogger } from './support.js';

// GET /api/models 컨트롤러 + 서비스 + 공유 OLLAMA_HTTP_CLIENT를 가짜 fetch로 검증한다 (DB/Ollama 없음).
// 실제 OllamaHttpClient(zod 응답 검증 포함)에 fetch 대역만 주입한다.

const APP_OPTIONS: Readonly<Pick<NestApplicationOptions, 'logger'>> = { logger: false };
const HOST = '127.0.0.1:3000';
const ORIGIN = 'http://127.0.0.1:3000';
const OLLAMA_URL = 'http://ollama.example';
const TIMEOUT_MS = 100;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function tag(name: string): Record<string, unknown> {
  return { name, model: name, size: 1, digest: 'sha256:x', modified_at: '2026-01-01T00:00:00Z' };
}

interface Recorder {
  readonly urls: string[];
  readonly fetch: FetchLike;
}

function recordingFetch(respond: (url: string, signal: AbortSignal) => Promise<Response>): Recorder {
  const urls: string[] = [];
  return {
    urls,
    fetch: (input, init) => {
      urls.push(input);
      return respond(input, init.signal);
    },
  };
}

const apps: NestFastifyApplication[] = [];

async function createTestApp(fetchImpl: FetchLike, envOverrides: Record<string, string> = {}): Promise<NestFastifyApplication> {
  const config = await buildRuntimeConfig({ HEALTH_TIMEOUT_MS: String(TIMEOUT_MS), ...envOverrides });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] })
    .overrideProvider(OLLAMA_HTTP_CLIENT)
    .useValue(new OllamaHttpClient(OLLAMA_URL, fetchImpl))
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(createApiFastifyAdapter(), APP_OPTIONS);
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

async function getModels(app: NestFastifyApplication): Promise<{ readonly status: number; readonly body: ModelListResponse; readonly raw: string }> {
  const response = await app.inject({ method: 'GET', url: '/api/models', headers: { host: HOST } });
  return { status: response.statusCode, body: ModelListResponseSchema.parse(JSON.parse(response.body)), raw: response.body };
}

function installedMap(body: ModelListResponse): Record<string, boolean | null> {
  return Object.fromEntries(body.items.map((item) => [item.profileId, item.installed]));
}

const PROFILE_IDS = ['qwen3-8b', 'exaone-3.5-7.8b', 'mistral-nemo-12b', 'gemma3-12b', 'qwen3-4b', 'bge-m3'];

describe('GET /api/models: Ollama 정상 (AC19)', () => {
  it('레지스트리의 Ollama 프로필 6개(이미지 제외)를 순서대로, 용도/설치 여부/기본 여부와 함께 돌려준다', async () => {
    const recorder = recordingFetch(() => Promise.resolve(jsonResponse({ models: [tag('qwen3:8b'), tag('bge-m3:latest'), tag('mistral-nemo:12b')] })));
    const app = await createTestApp(recorder.fetch);

    const { status, body } = await getModels(app);

    expect(status).toBe(200);
    expect(body.ollama).toEqual({ status: 'up' });
    expect(body.defaultChatProfileId).toBe('qwen3-8b');
    expect(body.items.map((item) => item.profileId)).toEqual(PROFILE_IDS);
    expect(body.items.map((item) => item.profileId)).not.toContain('flux2-klein-4b');
    expect(body.items.map((item) => [item.profileId, item.model, item.kind, item.purposes, item.installed, item.isDefault])).toEqual([
      ['qwen3-8b', 'qwen3:8b', 'chat', ['chat', 'summarize'], true, true],
      ['exaone-3.5-7.8b', 'exaone3.5:7.8b', 'chat', ['chat', 'summarize'], false, false],
      ['mistral-nemo-12b', 'mistral-nemo:12b', 'chat', ['chat'], true, false],
      ['gemma3-12b', 'gemma3:12b', 'chat', ['chat'], false, false],
      ['qwen3-4b', 'qwen3:4b', 'chat', ['chat', 'summarize'], false, false],
      ['bge-m3', 'bge-m3', 'embed', [], true, true],
    ]);
  });

  it('Ollama에는 /api/tags만 한 번 요청하고 /api/version이나 생성 엔드포인트는 호출하지 않는다', async () => {
    const recorder = recordingFetch(() => Promise.resolve(jsonResponse({ models: [] })));
    const app = await createTestApp(recorder.fetch);

    await getModels(app);

    expect(recorder.urls).toEqual([`${OLLAMA_URL}/api/tags`]);
  });

  it('설치된 모델이 없으면 up이고 모든 installed가 false다 (null이 아니다)', async () => {
    const app = await createTestApp(recordingFetch(() => Promise.resolve(jsonResponse({ models: [] }))).fetch);

    const { body } = await getModels(app);

    expect(body.ollama.status).toBe('up');
    expect(body.items.every((item) => item.installed === false)).toBe(true);
  });

  it('태그 없는 이름(bge-m3)은 :latest로 정규화해 대조하고, 다른 태그(qwen3:4b)는 qwen3:8b로 취급하지 않는다', async () => {
    const app = await createTestApp(recordingFetch(() => Promise.resolve(jsonResponse({ models: [tag('bge-m3'), tag('qwen3:4b')] }))).fetch);

    const { body } = await getModels(app);

    expect(installedMap(body)).toMatchObject({ 'bge-m3': true, 'qwen3-4b': true, 'qwen3-8b': false });
  });

  it('GET은 Origin 없이도 통과한다 (변경 요청이 아니다)', async () => {
    const app = await createTestApp(recordingFetch(() => Promise.resolve(jsonResponse({ models: [] }))).fetch);

    const response = await app.inject({ method: 'GET', url: '/api/models', headers: { host: HOST, origin: 'http://evil.example' } });

    expect(response.statusCode).toBe(200);
  });
});

describe('GET /api/models: Ollama 장애 (AC20)', () => {
  function expectDown(body: ModelListResponse): void {
    expect(body.ollama).toEqual({ status: 'down' });
    expect(body.defaultChatProfileId).toBe('qwen3-8b');
    expect(body.items.map((item) => item.profileId)).toEqual(PROFILE_IDS);
    expect(body.items.every((item) => item.installed === null)).toBe(true);
    // 설치 여부를 몰라도 용도와 기본 여부는 레지스트리에서 온다
    expect(body.items.find((item) => item.profileId === 'mistral-nemo-12b')?.purposes).toEqual(['chat']);
    expect(body.items.find((item) => item.profileId === 'bge-m3')?.purposes).toEqual([]);
    expect(body.items.find((item) => item.profileId === 'qwen3-8b')?.isDefault).toBe(true);
  }

  it('연결 거부(fetch 예외)는 200 down이고 모든 installed가 null이며 URL/오류 내용이 응답에 없다', async () => {
    const app = await createTestApp(recordingFetch(() => Promise.reject(new TypeError('fetch failed http://192.0.2.7:11434 ECONNREFUSED'))).fetch);

    const { status, body, raw } = await getModels(app);

    expect(status).toBe(200);
    expectDown(body);
    expect(raw).not.toContain('192.0.2.7');
    expect(raw).not.toContain('ECONNREFUSED');
    expect(raw).not.toContain('ollama.example');
  });

  it('HTTP 500은 200 down이다', async () => {
    const app = await createTestApp(recordingFetch(() => Promise.resolve(jsonResponse({ error: 'boom example-secret' }, 500))).fetch);

    const { status, body, raw } = await getModels(app);

    expect(status).toBe(200);
    expectDown(body);
    expect(raw).not.toContain('example-secret');
  });

  it('잘못된 JSON 본문은 200 down이다', async () => {
    const app = await createTestApp(recordingFetch(() => Promise.resolve(new Response('{"models": [not json', { status: 200 }))).fetch);

    const { status, body } = await getModels(app);

    expect(status).toBe(200);
    expectDown(body);
  });

  it('형식이 어긋난 응답(models가 문자열)은 200 down이다', async () => {
    const app = await createTestApp(recordingFetch(() => Promise.resolve(jsonResponse({ models: 'nope' }))).fetch);

    const { status, body } = await getModels(app);

    expect(status).toBe(200);
    expectDown(body);
  });

  it('클라이언트가 Result 대신 예외를 던져도 200 down이다', async () => {
    const config = await buildRuntimeConfig({ HEALTH_TIMEOUT_MS: String(TIMEOUT_MS) });
    const throwingClient = {
      listTags: (): Promise<never> => Promise.reject(new Error('unexpected failure example-secret')),
      getVersion: (): Promise<never> => Promise.reject(new Error('should not be called')),
    };
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] })
      .overrideProvider(OLLAMA_HTTP_CLIENT)
      .useValue(throwingClient)
      .compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(createApiFastifyAdapter(), APP_OPTIONS);
    app.setGlobalPrefix(API_GLOBAL_PREFIX);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/api/models' });

    expect(response.statusCode).toBe(200);
    expectDown(ModelListResponseSchema.parse(JSON.parse(response.body)));
    expect(response.body).not.toContain('example-secret');
  });

  it('응답하지 않는 Ollama(신호를 지키는 fetch)는 HEALTH_TIMEOUT_MS 안에 down으로 답한다', async () => {
    const hanging = recordingFetch(
      (_url, signal) =>
        new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const app = await createTestApp(hanging.fetch);

    const startedAt = performance.now();
    const { status, body } = await getModels(app);
    const elapsedMs = performance.now() - startedAt;

    expect(status).toBe(200);
    expectDown(body);
    expect(elapsedMs).toBeLessThan(1_500);
  });

  it('신호를 무시하고 영원히 대기하는 fetch도 HEALTH_TIMEOUT_MS + 250ms 여유 뒤에는 down으로 답한다', async () => {
    const ignoringSignal = recordingFetch(() => new Promise<Response>(() => undefined));
    const app = await createTestApp(ignoringSignal.fetch);

    const startedAt = performance.now();
    const { status, body } = await getModels(app);
    const elapsedMs = performance.now() - startedAt;

    expect(status).toBe(200);
    expectDown(body);
    expect(elapsedMs).toBeGreaterThanOrEqual(TIMEOUT_MS - 20);
    expect(elapsedMs).toBeLessThan(1_500);
  });
});

describe('/api/models 접근 제어 (AC18)', () => {
  it('허용되지 않은 Host는 421 MISDIRECTED_REQUEST이고 Ollama에 요청하지 않는다', async () => {
    const recorder = recordingFetch(() => Promise.resolve(jsonResponse({ models: [] })));
    const app = await createTestApp(recorder.fetch);

    const response = await app.inject({ method: 'GET', url: '/api/models', headers: { host: 'evil.example' } });

    expect(response.statusCode).toBe(421);
    expect(ApiErrorSchema.parse(JSON.parse(response.body)).error.code).toBe('MISDIRECTED_REQUEST');
    expect(recorder.urls).toEqual([]);
  });

  it('POST /api/models는 Origin이 없으면 403, 있으면 404다 (변경 엔드포인트 없음)', async () => {
    const recorder = recordingFetch(() => Promise.resolve(jsonResponse({ models: [] })));
    const app = await createTestApp(recorder.fetch);

    const forbidden = await app.inject({ method: 'POST', url: '/api/models', headers: { host: HOST } });
    const missing = await app.inject({ method: 'POST', url: '/api/models', headers: { host: HOST, origin: ORIGIN } });

    expect(forbidden.statusCode).toBe(403);
    expect(missing.statusCode).toBe(404);
    expect(recorder.urls).toEqual([]);
  });
});
