import type { NestApplicationOptions } from '@nestjs/common';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ApiErrorSchema, HealthResponseSchema } from '@lcc/shared';
import type { HealthResponse, OptionalComponentHealth } from '@lcc/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { API_GLOBAL_PREFIX } from '../src/app.factory.js';
import { AppModule } from '../src/app.module.js';
import {
  IMAGE_GENERATOR_STATUS,
  KAFKA_PROBE,
  OLLAMA_PROBE,
  POSTGRES_PROBE,
  RERANKER_STATUS,
} from '../src/health/probes/component-probe.js';
import type { ComponentProbe, OllamaProbePort, OptionalComponentProbe } from '../src/health/probes/component-probe.js';
import { buildRuntimeConfig, down, healthyModels, model, ollamaUp, up } from './support.js';

// GET /api/health 컨트롤러 + 전역 인터셉터/필터 + 프로브 DI를 컨테이너 없이 검증한다 (프로브만 대체)

const APP_OPTIONS: Readonly<Pick<NestApplicationOptions, 'logger'>> = { logger: false };

interface Overrides {
  postgres?: ComponentProbe;
  kafka?: ComponentProbe;
  ollama?: OllamaProbePort;
  reranker?: OptionalComponentProbe;
  imageGenerator?: OptionalComponentProbe;
}

const apps: NestFastifyApplication[] = [];

async function createTestApp(overrides: Overrides = {}): Promise<NestFastifyApplication> {
  const config = await buildRuntimeConfig({ HEALTH_TIMEOUT_MS: '200' });
  const optional = (status: OptionalComponentHealth): OptionalComponentProbe => ({ check: () => Promise.resolve(status) });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(config)] })
    .overrideProvider(POSTGRES_PROBE)
    .useValue(overrides.postgres ?? { check: () => Promise.resolve(up()) })
    .overrideProvider(KAFKA_PROBE)
    .useValue(overrides.kafka ?? { check: () => Promise.resolve(up()) })
    .overrideProvider(OLLAMA_PROBE)
    .useValue(overrides.ollama ?? { check: () => Promise.resolve(ollamaUp()) })
    .overrideProvider(RERANKER_STATUS)
    .useValue(overrides.reranker ?? optional({ status: 'disabled', provider: 'noop' }))
    .overrideProvider(IMAGE_GENERATOR_STATUS)
    .useValue(overrides.imageGenerator ?? optional({ status: 'not-installed', provider: 'mflux', detail: 'tools/x not found; run make setup' }))
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), APP_OPTIONS);
  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  apps.push(app);
  return app;
}

async function getHealth(app: NestFastifyApplication): Promise<{ status: number; body: HealthResponse; contentType: string }> {
  const response = await app.inject({ method: 'GET', url: '/api/health' });
  return {
    status: response.statusCode,
    body: HealthResponseSchema.parse(JSON.parse(response.body)),
    contentType: String(response.headers['content-type']),
  };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('GET /api/health (모듈 배선)', () => {
  it('모두 정상이면 200 ok이며 본문이 HealthResponseSchema를 만족한다', async () => {
    const app = await createTestApp();

    const { status, body, contentType } = await getHealth(app);

    expect(status).toBe(200);
    expect(contentType).toContain('application/json');
    expect(body.status).toBe('ok');
    expect(body.components.postgres.status).toBe('up');
    expect(body.components.kafka.status).toBe('up');
    expect(body.components.ollama.status).toBe('up');
    expect(body.components.reranker).toEqual({ status: 'disabled', provider: 'noop' });
    expect(body.components.imageGenerator.status).toBe('not-installed');
  });

  it('kafka down이면 200 degraded다 (503이 아니다)', async () => {
    const app = await createTestApp({ kafka: { check: () => Promise.resolve(down('TIMEOUT', 'kafka: health check timed out')) } });

    const { status, body } = await getHealth(app);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.components.kafka).toMatchObject({ status: 'down', error: { code: 'TIMEOUT' } });
  });

  it('ollama가 응답하지 않으면 200 degraded이고 ollama가 TIMEOUT down이다 (AC10)', async () => {
    const app = await createTestApp({
      ollama: { check: () => new Promise(() => undefined) },
    });

    const { status, body } = await getHealth(app);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.components.ollama).toMatchObject({ status: 'down', error: { code: 'TIMEOUT' } });
  });

  it('기본 모델이 설치되지 않았으면 200 degraded이고 해당 모델이 installed=false다 (AC10)', async () => {
    const models = [model('qwen3-8b', { installed: false, isDefault: true }), ...healthyModels().slice(2)];
    const app = await createTestApp({ ollama: { check: () => Promise.resolve(ollamaUp(models)) } });

    const { status, body } = await getHealth(app);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.components.ollama.status === 'up' ? body.components.ollama.models[0] : undefined).toMatchObject({
      profileId: 'qwen3-8b',
      installed: false,
      isDefault: true,
    });
  });

  it('postgres down이면 503이고 본문은 여전히 HealthResponse 형식(status down)이다', async () => {
    const app = await createTestApp({ postgres: { check: () => Promise.resolve(down('CONNECTION_FAILED', 'postgres: connection failed')) } });

    const { status, body } = await getHealth(app);

    expect(status).toBe(503);
    expect(body.status).toBe('down');
    expect(body.components.postgres).toMatchObject({ status: 'down', error: { code: 'CONNECTION_FAILED' } });
    // 다른 컴포넌트는 독립적으로 보고된다
    expect(body.components.kafka.status).toBe('up');
  });

  it('프로브가 던진 예외의 내용이 응답에 새지 않는다', async () => {
    const app = await createTestApp({
      kafka: { check: () => Promise.reject(new Error('broker 192.0.2.9:9092 SASL password=example-secret-value')) },
    });

    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('example-secret-value');
    expect(response.body).not.toContain('192.0.2.9');
    expect(HealthResponseSchema.parse(JSON.parse(response.body)).components.kafka).toMatchObject({
      status: 'down',
      error: { code: 'UNKNOWN', message: 'kafka: health check failed' },
    });
  });

  it('응답이 계약을 어기면 500 RESPONSE_VALIDATION_FAILED다 (서버 버그를 숨기지 않는다)', async () => {
    const app = await createTestApp({ postgres: { check: () => Promise.resolve(up(-5)) } });

    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(500);
    expect(ApiErrorSchema.parse(JSON.parse(response.body))).toEqual({
      error: { code: 'RESPONSE_VALIDATION_FAILED', message: 'Response validation failed' },
    });
  });

  it('prefix가 없는 /health는 404 NOT_FOUND ApiError다', async () => {
    const app = await createTestApp();

    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(404);
    expect(ApiErrorSchema.parse(JSON.parse(response.body)).error.code).toBe('NOT_FOUND');
  });

  it('GET 외 메서드는 ApiError 형식의 4xx다', async () => {
    const app = await createTestApp();

    const response = await app.inject({ method: 'POST', url: '/api/health', payload: {} });

    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.statusCode).toBeLessThan(500);
    expect(ApiErrorSchema.safeParse(JSON.parse(response.body)).success).toBe(true);
  });

  it('요청마다 새로 점검한다 (상태 변화가 다음 응답에 반영된다)', async () => {
    let kafkaUp = true;
    const app = await createTestApp({
      kafka: { check: () => Promise.resolve(kafkaUp ? up() : down('CONNECTION_FAILED', 'kafka: connection failed')) },
    });

    const first = await getHealth(app);
    kafkaUp = false;
    const second = await getHealth(app);
    kafkaUp = true;
    const third = await getHealth(app);

    expect([first.body.status, second.body.status, third.body.status]).toEqual(['ok', 'degraded', 'ok']);
  });
});
