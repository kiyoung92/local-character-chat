import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';
import path from 'node:path';

import { loadModelsConfig } from '@lcc/adapters';
import { API_ERROR_CODES, ApiErrorSchema } from '@lcc/shared';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { pino } from 'pino';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.factory.js';
import {
  MISDIRECTED_REQUEST_BODY,
  MISDIRECTED_REQUEST_STATUS,
  isAllowedHost,
  registerHostAllowlist,
  sanitizeHostForLog,
  sanitizeRequestLog,
} from '../src/common/host-allowlist.js';
import { WORKSPACE_ROOT, buildEnv } from './support.js';

// DNS rebinding 방어: Host 허용 목록 (isAllowedHost, sanitizeHostForLog, sanitizeRequestLog, 훅 등록, 요청 로그)

const ALLOWED = new Set(['127.0.0.1:3000', 'localhost:3000', '127.0.0.1:5173', 'localhost:5173']);

describe('isAllowedHost', () => {
  it.each([...ALLOWED])('%s는 허용한다', (host) => {
    expect(isAllowedHost(host, ALLOWED)).toBe(true);
  });

  it('대소문자를 구분하지 않는다', () => {
    expect(isAllowedHost('LocalHost:3000', ALLOWED)).toBe(true);
    expect(isAllowedHost('LOCALHOST:5173', ALLOWED)).toBe(true);
  });

  it('앞뒤 공백은 무시한다', () => {
    expect(isAllowedHost('  localhost:3000 ', ALLOWED)).toBe(true);
  });

  it('Host가 없으면(undefined) 거부한다', () => {
    expect(isAllowedHost(undefined, ALLOWED)).toBe(false);
  });

  it('빈 문자열과 공백뿐인 값은 거부한다', () => {
    expect(isAllowedHost('', ALLOWED)).toBe(false);
    expect(isAllowedHost('   ', ALLOWED)).toBe(false);
  });

  it.each([
    'localhost',
    '127.0.0.1',
    'localhost:3001',
    'localhost:30000',
    'evil.example',
    'evil.example:3000',
    'localhost:3000.evil.example',
    'localhost.evil.example:3000',
    'user@localhost:3000',
    'localhost:3000/',
    '[::1]:3000',
    '0.0.0.0:3000',
    'localhost:3000, evil.example',
  ])('%j는 거부한다', (host) => {
    expect(isAllowedHost(host, ALLOWED)).toBe(false);
  });

  it('허용 목록이 비어 있으면 모두 거부한다', () => {
    expect(isAllowedHost('localhost:3000', new Set())).toBe(false);
  });

  it('API_HOST=::1에서 파생된 [::1]:3000이 허용 집합에 있으면 통과하고 포트가 다르거나 대괄호가 없으면 거부한다', () => {
    const withIpv6 = new Set([...ALLOWED, '[::1]:3000']);

    expect(isAllowedHost('[::1]:3000', withIpv6)).toBe(true);
    expect(isAllowedHost('[::1]:3001', withIpv6)).toBe(false);
    expect(isAllowedHost('::1', withIpv6)).toBe(false);
    expect(isAllowedHost('[::1]', withIpv6)).toBe(false);
  });

  it('허용 집합은 소문자 항목을 가정한다 (대문자 항목은 호출 쪽 registerHostAllowlist가 소문자로 바꾼다)', () => {
    expect(isAllowedHost('localhost:3000', new Set(['LOCALHOST:3000']))).toBe(false);
  });
});

describe('sanitizeHostForLog', () => {
  it('Host가 없으면 (missing)이다', () => {
    expect(sanitizeHostForLog(undefined)).toBe('(missing)');
  });

  it('안전한 문자(영숫자 . : [ ] -)는 그대로 둔다', () => {
    expect(sanitizeHostForLog('evil-host.example:8080')).toBe('evil-host.example:8080');
    expect(sanitizeHostForLog('[::1]:3000')).toBe('[::1]:3000');
  });

  it('그 밖의 문자(공백, 따옴표, 중괄호, 개행, 제어 문자, 비 ASCII)는 ?로 바꾼다', () => {
    expect(sanitizeHostForLog('a b"c{d}e\nf\u0000g/h@i한')).toBe('a?b?c?d?e?f?g?h?i?');
  });

  it('64자를 넘으면 잘라 ...을 붙이고 정확히 64자는 그대로 둔다', () => {
    expect(sanitizeHostForLog('a'.repeat(64))).toBe('a'.repeat(64));
    expect(sanitizeHostForLog('a'.repeat(65))).toBe(`${'a'.repeat(64)}...`);
    expect(sanitizeHostForLog('a'.repeat(10_000))).toHaveLength(67);
  });

  it('빈 문자열은 빈 문자열이다', () => {
    expect(sanitizeHostForLog('')).toBe('');
  });

  it('결과는 JSON 로그를 깨뜨릴 문자를 포함하지 않는다', () => {
    const result = sanitizeHostForLog('x"}\n{"level":60,"msg":"forged"}');
    expect(result).not.toMatch(/["{}\n\s]/);
  });
});

describe('sanitizeRequestLog', () => {
  it('req.headers.host를 정리하고 나머지 필드는 그대로 둔다', () => {
    const serialized = { id: 'req-1', method: 'GET', url: '/api/health', headers: { host: 'evil.example"x', 'user-agent': 'curl' } };

    expect(sanitizeRequestLog(serialized)).toEqual({
      id: 'req-1',
      method: 'GET',
      url: '/api/health',
      headers: { host: 'evil.example?x', 'user-agent': 'curl' },
    });
  });

  it('원본 객체를 변경하지 않는다', () => {
    const headers = { host: 'a b' };
    const serialized = { headers };

    sanitizeRequestLog(serialized);

    expect(headers.host).toBe('a b');
    expect(serialized.headers).toBe(headers);
  });

  it('host가 문자열이 아니면 (missing)으로 바꾼다', () => {
    expect(sanitizeRequestLog({ headers: { host: 42 } })).toEqual({ headers: { host: '(missing)' } });
    expect(sanitizeRequestLog({ headers: { host: ['a', 'b'] } })).toEqual({ headers: { host: '(missing)' } });
  });

  it('긴 host는 잘라 낸다', () => {
    const result = sanitizeRequestLog({ headers: { host: 'a'.repeat(200) } });
    expect(result).toEqual({ headers: { host: `${'a'.repeat(64)}...` } });
  });

  it.each([
    ['객체가 아닌 값', 'text'],
    ['null', null],
    ['undefined', undefined],
    ['숫자', 7],
    ['headers가 없는 객체', { id: 'x' }],
    ['headers가 null', { headers: null }],
    ['headers가 문자열', { headers: 'host: x' }],
    ['host가 없는 headers', { headers: { accept: '*/*' } }],
  ])('%s는 그대로 돌려준다', (_name, value) => {
    expect(sanitizeRequestLog(value)).toBe(value);
  });
});

describe('MISDIRECTED_REQUEST 응답 상수', () => {
  it('상태 421과 ApiError 형식 본문이다', () => {
    expect(MISDIRECTED_REQUEST_STATUS).toBe(421);
    expect(ApiErrorSchema.parse(MISDIRECTED_REQUEST_BODY)).toEqual({
      error: { code: API_ERROR_CODES.MISDIRECTED_REQUEST, message: 'Request host is not allowed' },
    });
  });
});

describe('registerHostAllowlist (Fastify 훅)', () => {
  const instances: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(instances.splice(0).map((instance) => instance.close()));
  });

  async function build(allowedHosts: readonly string[]): Promise<{ readonly app: FastifyInstance; readonly handler: ReturnType<typeof vi.fn>; readonly logs: string[] }> {
    const logs: string[] = [];
    const logger = pino(
      { level: 'trace' },
      new Writable({
        write(chunk: Buffer | string, _encoding, callback): void {
          logs.push(String(chunk).trimEnd());
          callback();
        },
      }),
    );
    const app = fastify();
    registerHostAllowlist(app, allowedHosts, logger);
    const handler = vi.fn(() => ({ ok: true }));
    app.get('/ping', handler);
    app.post('/ping', handler);
    await app.ready();
    instances.push(app);
    return { app, handler, logs };
  }

  it('허용된 Host는 핸들러까지 도달한다', async () => {
    const { app, handler } = await build(['localhost:3000']);

    const response = await app.inject({ method: 'GET', url: '/ping', headers: { host: 'localhost:3000' } });

    expect(response.statusCode).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('허용되지 않은 Host는 핸들러를 호출하지 않고 421 ApiError를 보낸다', async () => {
    const { app, handler } = await build(['localhost:3000']);

    const response = await app.inject({ method: 'GET', url: '/ping', headers: { host: 'evil.example' } });

    expect(response.statusCode).toBe(421);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(JSON.parse(response.body)).toEqual(MISDIRECTED_REQUEST_BODY);
    expect(handler).not.toHaveBeenCalled();
  });

  it('등록되지 않은 경로도 허용되지 않은 Host면 404가 아니라 421이다', async () => {
    const { app } = await build(['localhost:3000']);

    const foreign = await app.inject({ method: 'GET', url: '/missing', headers: { host: 'evil.example' } });
    const allowed = await app.inject({ method: 'GET', url: '/missing', headers: { host: 'localhost:3000' } });

    expect(foreign.statusCode).toBe(421);
    expect(allowed.statusCode).toBe(404);
  });

  it('허용 목록 항목의 대문자는 소문자로 바꿔 비교한다', async () => {
    const { app } = await build(['LocalHost:3000']);

    const response = await app.inject({ method: 'GET', url: '/ping', headers: { host: 'localhost:3000' } });

    expect(response.statusCode).toBe(200);
  });

  it('API_HOST=::1 환경에서 파생된 허용 목록이면 Host: [::1]:3000 요청이 핸들러까지 도달한다', async () => {
    const { app, handler } = await build(buildEnv({ API_HOST: '::1' }).allowedHosts);

    const allowed = await app.inject({ method: 'GET', url: '/ping', headers: { host: '[::1]:3000' } });
    const foreign = await app.inject({ method: 'GET', url: '/ping', headers: { host: '[::1]:3001' } });

    expect(allowed.statusCode).toBe(200);
    expect(foreign.statusCode).toBe(421);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('API_HOST가 루프백이 아니면 [::1]:3000은 421이다', async () => {
    const { app } = await build(buildEnv({ API_HOST: '0.0.0.0' }).allowedHosts);

    const response = await app.inject({ method: 'GET', url: '/ping', headers: { host: '[::1]:3000' } });

    expect(response.statusCode).toBe(421);
  });

  it('허용 목록이 비어 있으면 모든 요청을 거부한다', async () => {
    const { app } = await build([]);

    const response = await app.inject({ method: 'GET', url: '/ping', headers: { host: 'localhost:3000' } });

    expect(response.statusCode).toBe(421);
  });

  it('거부할 때 경고 로그를 한 번 남기고 Host는 정리된 값이다', async () => {
    const { app, logs } = await build(['localhost:3000']);

    await app.inject({ method: 'POST', url: '/ping', headers: { host: 'evil.example"; drop' }, payload: {} });

    expect(logs).toHaveLength(1);
    expect(JSON.parse(logs[0] ?? '{}')).toMatchObject({
      level: 40,
      host: 'evil.example???drop',
      method: 'POST',
      msg: 'rejected request with a disallowed Host header',
    });
  });

  it('허용된 요청은 로그를 남기지 않는다', async () => {
    const { app, logs } = await build(['localhost:3000']);

    await app.inject({ method: 'GET', url: '/ping', headers: { host: 'localhost:3000' } });

    expect(logs).toEqual([]);
  });
});

// nestjs-pino/pino-http는 첫 앱의 로거를 프로세스 안에서 계속 쓰므로, 요청 로그를 보는 이 앱은 파일 안에서 한 번만 만든다.
describe('createApp: 요청 완료 로그의 Host 정리', () => {
  const lines: string[] = [];
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const models = await loadModelsConfig(path.join(WORKSPACE_ROOT, 'config', 'models.yaml'));
    if (!models.ok) {
      throw new Error(models.error.message);
    }
    const logger = pino(
      { level: 'trace' },
      new Writable({
        write(chunk: Buffer | string, _encoding, callback): void {
          lines.push(String(chunk).trimEnd());
          callback();
        },
      }),
    );
    // DB/Kafka/Ollama는 연결할 수 없는 주소다. 이 테스트의 요청은 모두 프로브에 도달하지 않는다.
    app = await createApp({ env: buildEnv({}), models: models.value, logger });
    app.useLogger(false);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('거부된 요청도 완료 로그가 남고 req.headers.host는 정리된 값이다', async () => {
    const hostile = 'evil.example/<b>;DROP TABLE';
    const before = lines.length;

    const response = await app.inject({ method: 'GET', url: '/api/health', headers: { host: hostile } });
    await vi.waitFor(() => {
      expect(lines.slice(before).join('\n')).toContain('request completed');
    });

    expect(response.statusCode).toBe(421);
    const output = lines.slice(before).join('\n');
    expect(output).not.toContain(hostile);
    expect(output).not.toContain('<b>');
    const completed = lines
      .slice(before)
      .map((line): unknown => JSON.parse(line))
      .find((record) => typeof record === 'object' && record !== null && 'msg' in record && record.msg === 'request completed');
    expect(completed).toMatchObject({ level: 40, res: { statusCode: 421 }, req: { headers: { host: 'evil.example??b??DROP?TABLE' } } });
  });

  it('허용된 Host 요청의 완료 로그는 Host를 그대로 둔다', async () => {
    const before = lines.length;

    const response = await app.inject({ method: 'GET', url: '/api/nope', headers: { host: 'localhost:3000' } });
    await vi.waitFor(() => {
      expect(lines.slice(before).join('\n')).toContain('request completed');
    });

    expect(response.statusCode).toBe(404);
    expect(lines.slice(before).join('\n')).toContain('"host":"localhost:3000"');
    expect(lines.slice(before).join('\n')).not.toContain('disallowed Host');
  });
});

