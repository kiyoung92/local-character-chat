import { createDbClient, runMigrations } from '@lcc/db';
import { HealthResponseSchema, ModelListResponseSchema, SessionListResponseSchema } from '@lcc/shared';
import http from 'node:http';

import {
  ManagedProcess,
  OllamaStub,
  distEntry,
  getFreePort,
  hasLogMessage,
  parseJsonLine,
  serverEnv,
  startKafka,
  startPostgres,
} from '@lcc/testing';
import type { KafkaTestContainer, PostgresTestContainer } from '@lcc/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// 빌드 산출물(tsc가 만든 apps/api/dist/main.js)을 실제 프로세스로 띄워 DI(데코레이터 메타데이터)와 종료 동작을 검증한다.
// Vitest(SWC)가 아닌 tsc 출력에서도 Nest DI가 동작하는지가 핵심이다.

let postgres: PostgresTestContainer;
let kafka: KafkaTestContainer;
let stub: OllamaStub;
const processes: ManagedProcess[] = [];

beforeAll(async () => {
  [postgres, kafka, stub] = await Promise.all([startPostgres(), startKafka(), OllamaStub.start({ mode: 'ok' })]);
});

afterAll(async () => {
  await stub.close();
  await Promise.all([postgres.container.stop(), kafka.container.stop()]);
});

afterEach(async () => {
  await Promise.all(processes.splice(0).map((managed) => managed.dispose()));
});

async function startApi(overrides: Record<string, string> = {}): Promise<{ readonly managed: ManagedProcess; readonly baseUrl: string }> {
  const port = await getFreePort();
  const managed = ManagedProcess.start(
    distEntry('apps/api/dist/main.js'),
    serverEnv({
      DATABASE_URL: postgres.url,
      KAFKA_BROKERS: kafka.brokers,
      OLLAMA_BASE_URL: stub.url,
      API_PORT: String(port),
      ...overrides,
    }),
  );
  processes.push(managed);
  await managed.waitForLine((line) => hasLogMessage(line, 'api listening'), 30_000);
  return { managed, baseUrl: `http://127.0.0.1:${String(port)}` };
}

interface RawResponse {
  readonly status: number;
  readonly body: string;
}

// fetch(undici)는 Host 헤더를 마음대로 바꾸기 어려워 node:http로 보낸다
function requestWithHost(baseUrl: string, requestPath: string, host: string): Promise<RawResponse> {
  const { port } = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port: Number(port), path: requestPath, method: 'GET', headers: { host } }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        body += chunk;
      });
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body });
      });
    });
    request.once('error', reject);
    request.end();
  });
}

describe('api dist 스모크 (AC6, AC7)', () => {
  it('부팅 후 GET /api/health가 200 ok로 응답한다 (DI가 모두 연결됨)', async () => {
    const { baseUrl } = await startApi();

    const response = await fetch(`${baseUrl}/api/health`);
    const body = HealthResponseSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.components.postgres.status).toBe('up');
    expect(body.components.kafka.status).toBe('up');
    expect(body.components.ollama.status).toBe('up');
  });

  it('JSON 로그를 stdout에 내보내고 listening 로그에 호스트와 포트가 있다', async () => {
    const { managed, baseUrl } = await startApi();

    const line = managed.stdoutLines.find((entry) => hasLogMessage(entry, 'api listening'));
    const record = line === undefined ? undefined : parseJsonLine(line);

    expect(record).toMatchObject({ msg: 'api listening', host: '127.0.0.1', port: Number(new URL(baseUrl).port) });
    // 컨테이너 환경에서 모든 stdout 줄이 JSON이다 (pretty 출력 아님)
    for (const entry of managed.stdoutLines) {
      expect(parseJsonLine(entry), entry).toBeDefined();
    }
  });

  it('CORS 헤더 없이 127.0.0.1에만 바인딩한다', async () => {
    const { baseUrl } = await startApi();

    const response = await fetch(`${baseUrl}/api/health`, { headers: { origin: 'http://evil.example' } });

    expect(response.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('요청 로그에서 Authorization/Cookie 헤더가 가려진다', async () => {
    const { managed, baseUrl } = await startApi({ LOG_LEVEL: 'debug' });

    await fetch(`${baseUrl}/api/health`, { headers: { authorization: 'Bearer example-token', cookie: 'session=example-cookie-value' } });
    await managed.waitForLine((line) => line.includes('"responseTime"') || line.includes('request completed'), 5_000);

    expect(managed.output).not.toContain('example-token');
    expect(managed.output).not.toContain('example-cookie-value');
    expect(managed.output).toContain('[REDACTED]');
  });

  it('존재하지 않는 경로는 ApiError 형식의 404다', async () => {
    const { baseUrl } = await startApi();

    const response = await fetch(`${baseUrl}/api/not-found`);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('SIGTERM을 받으면 정리 후 종료 코드 0으로 종료한다 (Kafka admin, pg 풀 해제)', async () => {
    const { managed, baseUrl } = await startApi();
    // Kafka admin 연결이 만들어지도록 한 번 호출한다
    await fetch(`${baseUrl}/api/health`);

    managed.kill('SIGTERM');
    const exit = await managed.waitForExit(10_000);

    // main.ts의 시그널 핸들러가 app.close() 후 process.exit(0)으로 마무리한다 (시그널로 죽지 않는다)
    expect(exit.exitCode, `exit=${String(exit.exitCode)} signal=${String(exit.signal)}`).toBe(0);
    expect(exit.signal).toBeNull();
    expect(exit.elapsedMs).toBeLessThan(10_000);
  });

  it('SIGINT를 받아도 종료 코드 0으로 종료한다', async () => {
    const { managed, baseUrl } = await startApi();
    await fetch(`${baseUrl}/api/health`);

    managed.kill('SIGINT');
    const exit = await managed.waitForExit(10_000);

    expect(exit.exitCode, `exit=${String(exit.exitCode)} signal=${String(exit.signal)}`).toBe(0);
    expect(exit.signal).toBeNull();
    expect(exit.elapsedMs).toBeLessThan(10_000);
  });
});

describe('api dist: Host 허용 목록 (DNS rebinding 방어)', () => {
  it('허용되지 않은 Host는 421 MISDIRECTED_REQUEST이고 헬스 본문을 내지 않는다', async () => {
    const { baseUrl } = await startApi();

    const response = await requestWithHost(baseUrl, '/api/health', 'evil.example');

    expect(response.status).toBe(421);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'MISDIRECTED_REQUEST', message: 'Request host is not allowed' } });
  });

  it('localhost:<API_PORT>와 대소문자가 섞인 Host는 통과한다', async () => {
    const { baseUrl } = await startApi();
    const { port } = new URL(baseUrl);

    const lower = await requestWithHost(baseUrl, '/api/health', `localhost:${port}`);
    const mixed = await requestWithHost(baseUrl, '/api/health', `LocalHost:${port}`);

    expect(lower.status).toBe(200);
    expect(mixed.status).toBe(200);
  });

  it('다른 포트의 localhost는 거부하고, 허용 목록에는 WEB_DEV_PORT가 반영된다', async () => {
    const webPort = await getFreePort();
    const { baseUrl } = await startApi({ WEB_DEV_PORT: String(webPort) });
    const { port } = new URL(baseUrl);

    expect((await requestWithHost(baseUrl, '/api/health', `localhost:${String(webPort)}`)).status).toBe(200);
    expect((await requestWithHost(baseUrl, '/api/health', `127.0.0.1:${String(webPort)}`)).status).toBe(200);
    expect((await requestWithHost(baseUrl, '/api/health', `localhost:${String(Number(port) + 1)}`)).status).toBe(421);
    expect((await requestWithHost(baseUrl, '/api/health', '127.0.0.1:5173')).status).toBe(421);
  });

  it('알 수 없는 경로도 허용되지 않은 Host면 404가 아니라 421이다', async () => {
    const { baseUrl } = await startApi();

    const response = await requestWithHost(baseUrl, '/api/not-found', 'evil.example');

    expect(response.status).toBe(421);
  });

  it('거부 로그에는 정리된 Host만 남는다', async () => {
    const { managed, baseUrl } = await startApi();

    await requestWithHost(baseUrl, '/api/health', 'evil.example"<x>');
    await managed.waitForLine((line) => hasLogMessage(line, 'rejected request with a disallowed Host header'), 5_000);

    const record = managed.stdoutLines.map(parseJsonLine).find((entry) => entry?.['msg'] === 'rejected request with a disallowed Host header');
    expect(record).toMatchObject({ level: 40, host: 'evil.example??x?', method: 'GET' });
    expect(managed.output).not.toContain('<x>');
  });

  it('API_HOST가 루프백이 아니면 경고 로그를 남기고, 루프백이면 남기지 않는다', async () => {
    const loopback = await startApi();
    expect(loopback.managed.stdoutLines.some((line) => parseJsonLine(line)?.['msg'] === 'API_HOST is not a loopback address; the api is reachable from other hosts')).toBe(false);
    await loopback.managed.dispose();

    const exposed = await startApi({ API_HOST: '0.0.0.0' });
    const warning = exposed.managed.stdoutLines.map(parseJsonLine).find((entry) => entry?.['msg'] === 'API_HOST is not a loopback address; the api is reachable from other hosts');
    expect(warning).toMatchObject({ level: 40, host: '0.0.0.0' });
  });
});

describe('api dist: 세션/모델 모듈 DI (M1 I4)', () => {
  beforeAll(async () => {
    // 세션 목록은 chat_sessions를 조회하므로 마이그레이션된 DB가 필요하다
    const client = createDbClient(postgres.url, { max: 1, applicationName: 'lcc-api-dist-smoke-migrate' });
    try {
      await runMigrations(client.db);
    } finally {
      await client.close();
    }
  });

  it('GET /api/sessions는 마이그레이션된 DB에서 200 { items: [] }이다 (SessionsModule이 tsc 출력에서 연결됨)', async () => {
    const { baseUrl } = await startApi();

    const response = await fetch(`${baseUrl}/api/sessions`);

    expect(response.status).toBe(200);
    expect(SessionListResponseSchema.parse(await response.json())).toEqual({ items: [] });
  });

  it('GET /api/sessions의 잘못된 limit은 400이고 존재하지 않는 대화는 404다', async () => {
    const { baseUrl } = await startApi();

    const badLimit = await fetch(`${baseUrl}/api/sessions?limit=0`);
    const missing = await fetch(`${baseUrl}/api/sessions/00000000-0000-4000-8000-000000000009`);

    expect(badLimit.status).toBe(400);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: 'NOT_FOUND', message: 'Session not found' } });
  });

  it('GET /api/models는 200이고 스텁 설치 목록을 반영한다 (ModelsModule과 공유 OllamaModule이 연결됨)', async () => {
    const { baseUrl } = await startApi();

    const response = await fetch(`${baseUrl}/api/models`);
    const body = ModelListResponseSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(body.ollama.status).toBe('up');
    expect(body.defaultChatProfileId).toBe('qwen3-8b');
    expect(body.items.find((item) => item.profileId === 'qwen3-8b')?.installed).toBe(true);
    expect(body.items.find((item) => item.profileId === 'gemma3-12b')?.installed).toBe(false);
  });

  it('허용되지 않은 Host로 보낸 /api/sessions, /api/models는 421이다', async () => {
    const { baseUrl } = await startApi();

    expect((await requestWithHost(baseUrl, '/api/sessions', 'evil.example')).status).toBe(421);
    expect((await requestWithHost(baseUrl, '/api/models', 'evil.example')).status).toBe(421);
  });

  it('교차 출처 POST /api/sessions는 403이다', async () => {
    const { baseUrl } = await startApi();

    const response = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ characterId: '00000000-0000-4000-8000-000000000009', characterVersionNo: 1 }),
    });

    expect(response.status).toBe(403);
  });
});
