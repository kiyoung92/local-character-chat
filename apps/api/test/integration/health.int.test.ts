import { loadModelsConfig } from '@lcc/adapters';
import { API_ERROR_CODES, ApiErrorSchema, HEALTH_ERROR_CODES, HealthResponseSchema } from '@lcc/shared';
import type { HealthResponse } from '@lcc/shared';
import { OllamaStub, getFreePort, startKafka, startPostgres } from '@lcc/testing';
import type { KafkaTestContainer, PostgresTestContainer } from '@lcc/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Socket } from 'node:net';
import path from 'node:path';
import { Writable } from 'node:stream';
import { pino } from 'pino';
import type { Logger } from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.factory.js';
import { silentLogger, buildEnv, WORKSPACE_ROOT } from '../support.js';

// AC7~AC10: 실제 Postgres/Kafka 컨테이너와 OllamaStub으로 GET /api/health를 검증한다

let postgres: PostgresTestContainer;
let kafka: KafkaTestContainer;
let stub: OllamaStub;
const apps: NestFastifyApplication[] = [];

beforeAll(async () => {
  [postgres, kafka, stub] = await Promise.all([startPostgres(), startKafka(), OllamaStub.start({ mode: 'ok' })]);
});

afterAll(async () => {
  await stub.close();
  await Promise.all([postgres.container.stop(), kafka.container.stop()]);
});

afterEach(async () => {
  stub.setMode('ok');
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

// buildEnv의 기본 API_PORT(3000)에서 파생한 Host 허용 목록에 들어 있는 값
const ALLOWED_HOST = '127.0.0.1:3000';

interface EnvOptions {
  readonly logger?: Logger;
  // buildEnv에 덮어쓸 추가 환경 변수 (예: API_PORT, WEB_DEV_PORT)
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly databaseUrl?: string;
  readonly brokers?: string;
  readonly ollamaUrl?: string;
  readonly healthTimeoutMs?: number;
}

async function startApi(options: EnvOptions = {}): Promise<NestFastifyApplication> {
  const models = await loadModelsConfig(path.join(WORKSPACE_ROOT, 'config', 'models.yaml'));
  if (!models.ok) {
    throw new Error(models.error.message);
  }
  const env = buildEnv({
    DATABASE_URL: options.databaseUrl ?? postgres.url,
    KAFKA_BROKERS: options.brokers ?? kafka.brokers,
    OLLAMA_BASE_URL: options.ollamaUrl ?? stub.url,
    HEALTH_TIMEOUT_MS: String(options.healthTimeoutMs ?? 1500),
    ...options.extraEnv,
  });
  const app = await createApp({ env, models: models.value, logger: options.logger ?? silentLogger() });
  app.useLogger(false);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  apps.push(app);
  return app;
}

interface HealthResult {
  readonly status: number;
  readonly body: HealthResponse;
  readonly raw: string;
  readonly elapsedMs: number;
}

async function checkHealth(app: NestFastifyApplication): Promise<HealthResult> {
  const started = performance.now();
  const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host: ALLOWED_HOST } });
  const elapsedMs = performance.now() - started;
  return {
    status: response.statusCode,
    body: HealthResponseSchema.parse(JSON.parse(response.body)),
    raw: response.body,
    elapsedMs,
  };
}

function ollamaModels(body: HealthResponse): readonly { profileId: string; installed: boolean; isDefault: boolean }[] {
  return body.components.ollama.status === 'up' ? body.components.ollama.models : [];
}

describe('정상 상태 (AC7)', () => {
  it('200 ok: postgres, kafka, ollama가 up이고 3초 안에 응답한다', async () => {
    const app = await startApi();

    // 첫 호출은 Kafka admin 연결을 포함한다
    const first = await checkHealth(app);

    expect(first.status).toBe(200);
    expect(first.body.status).toBe('ok');
    expect(first.body.components.postgres.status).toBe('up');
    expect(first.body.components.kafka.status).toBe('up');
    expect(first.body.components.ollama.status).toBe('up');
    expect(first.elapsedMs).toBeLessThan(3000);

    const second = await checkHealth(app);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('ok');
    expect(second.elapsedMs).toBeLessThan(3000);
  });

  it('Ollama 모델 목록에 qwen3:8b와 bge-m3가 installed, isDefault로 나온다', async () => {
    const app = await startApi();

    const { body } = await checkHealth(app);

    expect(body.components.ollama).toMatchObject({ status: 'up', version: '0.0.0-stub' });
    const byProfile = new Map(ollamaModels(body).map((entry) => [entry.profileId, entry]));
    expect(byProfile.get('qwen3-8b')).toMatchObject({ installed: true, isDefault: true });
    expect(byProfile.get('bge-m3')).toMatchObject({ installed: true, isDefault: true });
    expect(byProfile.get('exaone-3.5-7.8b')).toMatchObject({ installed: false, isDefault: false });
  });

  it('reranker는 disabled/noop이고 imageGenerator는 disabled 또는 not-installed다', async () => {
    const app = await startApi();

    const { body } = await checkHealth(app);

    expect(body.components.reranker).toEqual({ status: 'disabled', provider: 'noop' });
    expect(['disabled', 'not-installed']).toContain(body.components.imageGenerator.status);
    expect(body.components.imageGenerator.provider).toBe('mflux');
  });

  it('응답 본문에 연결 문자열, 비밀번호, 절대 경로가 없다', async () => {
    const app = await startApi();

    const { raw } = await checkHealth(app);

    expect(raw).not.toContain('example_test_password');
    expect(raw).not.toContain('postgres://');
    expect(raw).not.toContain(WORKSPACE_ROOT);
  });
});

describe('Ollama 장애 (AC10)', () => {
  it('기본 모델이 없으면(missing-model) 200 degraded이고 installed=false다', async () => {
    stub.setMode('missing-model');
    const app = await startApi();

    const { status, body } = await checkHealth(app);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.components.ollama.status).toBe('up');
    const models = ollamaModels(body);
    expect(models.find((entry) => entry.profileId === 'qwen3-8b')).toMatchObject({ installed: false, isDefault: true });
    expect(models.find((entry) => entry.profileId === 'bge-m3')).toMatchObject({ installed: false, isDefault: true });
    expect(body.components.postgres.status).toBe('up');
    expect(body.components.kafka.status).toBe('up');
  });

  it('HTTP 500이면 200 degraded이고 ollama가 INVALID_RESPONSE로 down이다', async () => {
    stub.setMode('http-500');
    const app = await startApi();

    const { status, body } = await checkHealth(app);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.components.ollama).toMatchObject({
      status: 'down',
      error: { code: 'INVALID_RESPONSE', message: 'ollama: unexpected response' },
    });
  });

  it('본문이 JSON이 아니면 200 degraded이고 INVALID_RESPONSE다', async () => {
    stub.setMode('invalid-json');
    const app = await startApi();

    const { status, body } = await checkHealth(app);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.components.ollama).toMatchObject({ status: 'down', error: { code: 'INVALID_RESPONSE' } });
  });

  it('응답하지 않으면(hang) 제한 시간 안에 200 degraded이고 TIMEOUT이다', async () => {
    stub.setMode('hang');
    const app = await startApi({ healthTimeoutMs: 800 });

    const { status, body, elapsedMs } = await checkHealth(app);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.components.ollama).toMatchObject({
      status: 'down',
      error: { code: 'TIMEOUT', message: 'ollama: health check timed out' },
    });
    expect(elapsedMs).toBeLessThan(2500);
  });

  it('Ollama에 연결할 수 없으면 200 degraded이고 CONNECTION_FAILED다', async () => {
    const closedPort = await getFreePort();
    const app = await startApi({ ollamaUrl: `http://127.0.0.1:${String(closedPort)}` });

    const { status, body } = await checkHealth(app);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    expect(body.components.ollama).toMatchObject({ status: 'down', error: { code: 'CONNECTION_FAILED' } });
  });

  it('장애가 해소되면 같은 앱 인스턴스에서 ok로 돌아온다', async () => {
    const app = await startApi();
    expect((await checkHealth(app)).body.status).toBe('ok');

    stub.setMode('http-500');
    expect((await checkHealth(app)).body.status).toBe('degraded');

    stub.setMode('ok');
    expect((await checkHealth(app)).body.status).toBe('ok');
  });
});

describe('Kafka 장애 (AC8)', () => {
  it('브로커에 연결할 수 없으면 3초 안에 200 degraded이고 kafka가 down이다', async () => {
    const closedPort = await getFreePort();
    // 기본 HEALTH_TIMEOUT_MS(2000)로 검증한다
    const app = await startApi({ brokers: `127.0.0.1:${String(closedPort)}`, healthTimeoutMs: 2000 });

    const { status, body, elapsedMs } = await checkHealth(app);

    expect(status).toBe(200);
    expect(body.status).toBe('degraded');
    // 계약(D10)이 허용하는 코드이고, 접속 불가 브로커는 TIMEOUT 또는 CONNECTION_FAILED로 분류돼야 한다 (UNKNOWN 금지).
    expect(body.components.kafka.status).toBe('down');
    if (body.components.kafka.status === 'down') {
      expect(HEALTH_ERROR_CODES).toContain(body.components.kafka.error.code);
      expect(['TIMEOUT', 'CONNECTION_FAILED']).toContain(body.components.kafka.error.code);
      expect(body.components.kafka.error.message).toMatch(/^kafka: /);
    }
    expect(elapsedMs).toBeLessThanOrEqual(3000);
    // postgres와 ollama는 영향이 없다
    expect(body.components.postgres.status).toBe('up');
    expect(body.components.ollama.status).toBe('up');
  });

  it('연속 호출해도 매번 3초 안에 degraded로 응답한다 (재연결 시도가 응답을 막지 않는다)', async () => {
    const closedPort = await getFreePort();
    const app = await startApi({ brokers: `127.0.0.1:${String(closedPort)}`, healthTimeoutMs: 2000 });

    for (let i = 0; i < 3; i += 1) {
      const { status, body, elapsedMs } = await checkHealth(app);
      expect(status).toBe(200);
      expect(body.status).toBe('degraded');
      expect(elapsedMs, `attempt ${String(i + 1)}`).toBeLessThanOrEqual(3000);
      // 첫 호출뿐 아니라 이후 호출도 UNKNOWN이 아니어야 한다
      expect(body.components.kafka.status, `attempt ${String(i + 1)}`).toBe('down');
      if (body.components.kafka.status === 'down') {
        expect(['TIMEOUT', 'CONNECTION_FAILED'], `attempt ${String(i + 1)} code=${body.components.kafka.error.code}`).toContain(
          body.components.kafka.error.code,
        );
      }
    }
  });

  it('kafka 오류 메시지는 브로커 주소를 포함하지 않는다', async () => {
    const closedPort = await getFreePort();
    const app = await startApi({ brokers: `127.0.0.1:${String(closedPort)}`, healthTimeoutMs: 1000 });

    const { raw } = await checkHealth(app);

    expect(raw).not.toContain(String(closedPort));
  });
});

describe('Postgres 장애 (AC9)', () => {
  it('연결할 수 없으면 503이고 status는 down이며 다른 컴포넌트는 독립적으로 보고된다', async () => {
    const closedPort = await getFreePort();
    const app = await startApi({ databaseUrl: `postgres://example_user:example-db-secret@127.0.0.1:${String(closedPort)}/lcc` });

    const { status, body, raw } = await checkHealth(app);

    expect(status).toBe(503);
    expect(body.status).toBe('down');
    expect(body.components.postgres).toMatchObject({ status: 'down', error: { code: 'CONNECTION_FAILED', message: 'postgres: connection failed' } });
    expect(body.components.kafka.status).toBe('up');
    expect(body.components.ollama.status).toBe('up');
    expect(raw).not.toContain('example-db-secret');
    expect(raw).not.toContain(String(closedPort));
  });

  it('postgres가 내려가도 앱은 살아 있어 다음 요청에 계속 응답한다', async () => {
    const closedPort = await getFreePort();
    const app = await startApi({ databaseUrl: `postgres://example_user:example_password@127.0.0.1:${String(closedPort)}/lcc` });

    const first = await checkHealth(app);
    const second = await checkHealth(app);

    expect([first.status, second.status]).toEqual([503, 503]);
  });
});

describe('기타 HTTP 동작', () => {
  it('알 수 없는 경로는 404 NOT_FOUND ApiError다', async () => {
    const app = await startApi();

    const response = await app.inject({ method: 'GET', url: '/api/nope', headers: { host: ALLOWED_HOST } });

    expect(response.statusCode).toBe(404);
    expect(ApiErrorSchema.parse(JSON.parse(response.body)).error.code).toBe('NOT_FOUND');
  });

  it('CORS 헤더를 내보내지 않는다 (웹은 Vite 프록시로 호출)', async () => {
    const app = await startApi();

    const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host: ALLOWED_HOST, origin: 'http://evil.example' } });

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});

// JSON 로그 줄을 모으는 pino (Host 거부 로그 검증용)
function captureJsonLogger(): { readonly logger: Logger; readonly lines: string[]; readonly records: () => Record<string, unknown>[] } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback): void {
      lines.push(String(chunk).trimEnd());
      callback();
    },
  });
  const records = (): Record<string, unknown>[] =>
    lines.flatMap((line) => {
      const parsed: unknown = JSON.parse(line);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? [Object.fromEntries(Object.entries(parsed))] : [];
    });
  return { logger: pino({ level: 'trace' }, stream), lines, records };
}

// Host 헤더 없는 HTTP/1.0 요청을 소켓으로 직접 보낸다 (Node의 HTTP/1.1은 Host가 없으면 서버가 먼저 400으로 거부한다)
async function rawRequestWithoutHost(port: number, requestPath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    let received = '';
    socket.setEncoding('utf8');
    socket.setTimeout(5_000, () => {
      socket.destroy(new Error('raw request timed out'));
    });
    socket.on('data', (chunk: string) => {
      received += chunk;
    });
    socket.once('error', reject);
    socket.once('close', () => {
      resolve(received);
    });
    socket.connect(port, '127.0.0.1', () => {
      socket.write(`GET ${requestPath} HTTP/1.0\r\n\r\n`);
    });
  });
}

describe('Host 허용 목록 (DNS rebinding 방어)', () => {
  it('허용되지 않은 Host는 421 MISDIRECTED_REQUEST ApiError이고 헬스 본문을 내지 않는다', async () => {
    const app = await startApi();

    const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host: 'evil.example:3000' } });

    expect(response.statusCode).toBe(421);
    expect(response.headers['content-type']).toContain('application/json');
    const body = ApiErrorSchema.parse(JSON.parse(response.body));
    expect(body).toEqual({ error: { code: API_ERROR_CODES.MISDIRECTED_REQUEST, message: 'Request host is not allowed' } });
    expect(response.body).not.toContain('components');
  });

  it('거부된 요청은 헬스 프로브를 실행하지 않는다 (Postgres 장애 상태에서도 503이 아니라 421)', async () => {
    const closedPort = await getFreePort();
    const app = await startApi({ databaseUrl: `postgres://example_user:example_password@127.0.0.1:${String(closedPort)}/lcc` });

    const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host: 'evil.example' } });

    expect(response.statusCode).toBe(421);
  });

  it('알 수 없는 경로도 허용되지 않은 Host면 404가 아니라 421이다 (라우팅 전에 거부)', async () => {
    const app = await startApi();

    const foreign = await app.inject({ method: 'GET', url: '/api/nope', headers: { host: 'evil.example:3000' } });
    const root = await app.inject({ method: 'GET', url: '/', headers: { host: 'evil.example:3000' } });

    expect(foreign.statusCode).toBe(421);
    expect(ApiErrorSchema.parse(JSON.parse(foreign.body)).error.code).toBe('MISDIRECTED_REQUEST');
    expect(root.statusCode).toBe(421);
    // 허용된 Host로는 여전히 404다
    const allowed = await app.inject({ method: 'GET', url: '/api/nope', headers: { host: ALLOWED_HOST } });
    expect(allowed.statusCode).toBe(404);
  });

  it('POST 같은 다른 메서드도 허용되지 않은 Host면 421이다', async () => {
    const app = await startApi();

    const response = await app.inject({ method: 'POST', url: '/api/anything', headers: { host: 'evil.example:3000' }, payload: {} });

    expect(response.statusCode).toBe(421);
  });

  it('허용 목록의 모든 항목(127.0.0.1/localhost x API 포트/Vite 포트)은 통과한다', async () => {
    const app = await startApi();

    for (const host of ['127.0.0.1:3000', 'localhost:3000', '127.0.0.1:5173', 'localhost:5173']) {
      const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host } });
      expect(response.statusCode, host).toBe(200);
    }
  });

  it('Host 이름은 대소문자를 구분하지 않는다', async () => {
    const app = await startApi();

    for (const host of ['LocalHost:3000', 'LOCALHOST:5173', 'LocalHost:5173']) {
      const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host } });
      expect(response.statusCode, host).toBe(200);
    }
  });

  it('포트가 없거나 다르거나 접미사/접두사를 붙인 Host는 거부한다', async () => {
    const app = await startApi();

    const rejected = [
      'localhost',
      '127.0.0.1',
      'localhost:3001',
      '127.0.0.1:80',
      'localhost:3000.evil.example',
      'evil.example:3000@localhost:3000',
      'localhost.evil.example:3000',
      'xlocalhost:3000',
      '[::1]:3000',
      '0.0.0.0:3000',
    ];
    for (const host of rejected) {
      const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host } });
      expect(response.statusCode, host).toBe(421);
    }
  });

  it('빈 Host 헤더는 허용되지 않는다', async () => {
    const app = await startApi();

    const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host: '' } });

    // 빈 값이면 inject가 기본 Host(localhost:80)를 채우므로 어느 쪽이든 허용 목록 밖이다
    expect(response.statusCode).toBe(421);
  });

  it('Host 헤더가 없는 요청(HTTP/1.0)은 거부한다', async () => {
    const app = await startApi();
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    if (typeof address !== 'object' || address === null) {
      throw new Error('server address is not available');
    }

    const raw = await rawRequestWithoutHost(address.port, '/api/health');

    expect(raw).toMatch(/^HTTP\/1\.[01] 421 /);
    expect(raw).toContain('MISDIRECTED_REQUEST');
    expect(raw).not.toContain('components');
  });

  it('사용자 지정 포트(API_PORT, WEB_DEV_PORT)에서 허용 목록이 파생된다', async () => {
    const app = await startApi({ extraEnv: { API_PORT: '4000', WEB_DEV_PORT: '4100' } });

    const allowed = [
      await app.inject({ method: 'GET', url: '/api/health', headers: { host: 'localhost:4000' } }),
      await app.inject({ method: 'GET', url: '/api/health', headers: { host: '127.0.0.1:4100' } }),
    ];
    const rejected = [
      await app.inject({ method: 'GET', url: '/api/health', headers: { host: '127.0.0.1:3000' } }),
      await app.inject({ method: 'GET', url: '/api/health', headers: { host: 'localhost:5173' } }),
    ];

    expect(allowed.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(rejected.map((response) => response.statusCode)).toEqual([421, 421]);
  });

  it('거부 로그에는 정리된 Host만 남고 원본(제어 문자/따옴표/과도한 길이)은 남지 않는다', async () => {
    const { logger, lines, records } = captureJsonLogger();
    const app = await startApi({ logger });
    const hostile = `evil.example"}{"level":60,"msg":"forged <script>${'a'.repeat(200)}`;

    const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host: hostile } });

    expect(response.statusCode).toBe(421);
    const warning = records().find((record) => record['msg'] === 'rejected request with a disallowed Host header');
    expect(warning).toBeDefined();
    const logged = String(warning?.['host']);
    expect(logged).not.toMatch(/["{}<>\s]/);
    expect(logged.length).toBeLessThanOrEqual(64 + '...'.length);
    expect(logged.endsWith('...')).toBe(true);
    expect(warning).toMatchObject({ level: 40, method: 'GET' });
    // 위조한 로그 레코드가 만들어지지 않았고(줄 단위 JSON), 원본 문자열이 어디에도 없다
    expect(records().some((record) => record['level'] === 60)).toBe(false);
    expect(lines.join('\n')).not.toContain('forged <script>');
    expect(lines.join('\n')).not.toContain('"msg":"forged');
  });

  it('허용된 Host 요청은 거부 로그를 남기지 않는다', async () => {
    const { logger, lines } = captureJsonLogger();
    const app = await startApi({ logger });

    const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host: ALLOWED_HOST } });

    expect(response.statusCode).toBe(200);
    expect(lines.join('\n')).not.toContain('disallowed Host');
  });
});
