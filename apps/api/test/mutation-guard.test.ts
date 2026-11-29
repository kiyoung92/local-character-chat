import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';

import { API_ERROR_CODES, ApiErrorSchema } from '@lcc/shared';
import { pino } from 'pino';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  FORBIDDEN_BODY,
  FORBIDDEN_STATUS,
  UNSUPPORTED_MEDIA_TYPE_BODY,
  UNSUPPORTED_MEDIA_TYPE_STATUS,
  buildAllowedOrigins,
  evaluateMutationRequest,
  registerMutationGuard,
  sanitizeHeaderForLog,
} from '../src/common/mutation-guard.js';
import type { MutationDecision } from '../src/common/mutation-guard.js';
import { buildEnv } from './support.js';

// 변경 요청 CSRF 방어(AC2.1, AC2.2): 허용 출처 파생, 순수 판정 매트릭스, Fastify 훅, 로그 정제

const ALLOWED_HOSTS = ['127.0.0.1:3000', 'localhost:3000', '127.0.0.1:5173', 'localhost:5173'];
const ALLOWED = buildAllowedOrigins(ALLOWED_HOSTS);
const GOOD_ORIGIN = 'http://127.0.0.1:3000';
const MUTATING_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;

function evaluate(method: string, headers: Record<string, string | string[] | undefined>): MutationDecision {
  return evaluateMutationRequest({ method, headers }, ALLOWED);
}

function expectReject(decision: MutationDecision, reason: string): void {
  expect(decision.ok).toBe(false);
  if (decision.ok) {
    return;
  }
  expect(decision.reason).toBe(reason);
  expect(decision.status).toBe(reason === 'unsupported_media_type' ? 415 : 403);
}

describe('응답 상수', () => {
  it('403 FORBIDDEN과 415 UNSUPPORTED_MEDIA_TYPE ApiError 본문이다', () => {
    expect(FORBIDDEN_STATUS).toBe(403);
    expect(UNSUPPORTED_MEDIA_TYPE_STATUS).toBe(415);
    expect(ApiErrorSchema.parse(FORBIDDEN_BODY)).toEqual({
      error: { code: API_ERROR_CODES.FORBIDDEN, message: 'Cross-site request rejected' },
    });
    expect(ApiErrorSchema.parse(UNSUPPORTED_MEDIA_TYPE_BODY)).toEqual({
      error: { code: API_ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, message: 'Content-Type must be application/json' },
    });
  });
});

describe('buildAllowedOrigins', () => {
  it('각 허용 Host에 http:// 를 붙이고 소문자로 만든다', () => {
    expect([...buildAllowedOrigins(['LocalHost:3000', '127.0.0.1:5173'])].sort()).toEqual(['http://127.0.0.1:5173', 'http://localhost:3000']);
  });

  it('https 출처와 Host 목록에 없는 출처는 포함하지 않는다', () => {
    const origins = buildAllowedOrigins(['localhost:3000']);

    expect(origins.has('https://localhost:3000')).toBe(false);
    expect(origins.has('http://localhost')).toBe(false);
    expect(origins.has('http://evil.example')).toBe(false);
  });

  it('빈 목록이면 빈 집합이다', () => {
    expect(buildAllowedOrigins([]).size).toBe(0);
  });

  it('실제 ServerEnv.allowedHosts에서 파생하면 API/WEB 포트의 루프백 출처가 들어 있다', () => {
    const origins = buildAllowedOrigins(buildEnv({ API_PORT: '3000', WEB_DEV_PORT: '5173' }).allowedHosts);

    expect(origins.has('http://127.0.0.1:3000')).toBe(true);
    expect(origins.has('http://localhost:5173')).toBe(true);
  });
});

describe('evaluateMutationRequest: 안전한 메서드', () => {
  it.each(['GET', 'HEAD', 'OPTIONS', 'get', 'head', 'options'])('%s는 교차 출처 Origin이어도 통과한다', (method) => {
    expect(evaluate(method, { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' })).toEqual({ ok: true });
  });

  it('GET은 헤더가 하나도 없어도 통과한다', () => {
    expect(evaluate('GET', {})).toEqual({ ok: true });
  });
});

describe('evaluateMutationRequest: Origin이 있는 경우 (AC2.1)', () => {
  it.each(MUTATING_METHODS)('%s: 교차 출처 http://evil.example는 403 origin_mismatch다', (method) => {
    const decision = evaluate(method, { origin: 'http://evil.example' });

    expectReject(decision, 'origin_mismatch');
    expect(decision).toMatchObject({ body: FORBIDDEN_BODY });
  });

  it.each(MUTATING_METHODS)('%s: 허용 출처는 통과한다', (method) => {
    expect(evaluate(method, { origin: GOOD_ORIGIN })).toEqual({ ok: true });
  });

  it.each(ALLOWED_HOSTS)('허용 Host %s의 http 출처를 모두 허용한다', (host) => {
    expect(evaluate('POST', { origin: `http://${host}` })).toEqual({ ok: true });
  });

  it('대소문자와 앞뒤 공백을 무시한다', () => {
    expect(evaluate('POST', { origin: 'HTTP://LOCALHOST:5173' })).toEqual({ ok: true });
    expect(evaluate('POST', { origin: '  http://localhost:5173  ' })).toEqual({ ok: true });
  });

  it('메서드 이름은 대소문자를 구분하지 않고 변경 요청으로 취급한다', () => {
    expectReject(evaluate('post', { origin: 'http://evil.example' }), 'origin_mismatch');
  });

  it('PROPFIND 같은 임의 메서드도 변경 요청으로 취급한다', () => {
    expectReject(evaluate('PROPFIND', { origin: 'http://evil.example' }), 'origin_mismatch');
  });

  it.each([
    ['null 출처 (샌드박스 iframe, file://)', 'null'],
    ['빈 문자열', ''],
    ['다른 포트', 'http://127.0.0.1:3001'],
    ['포트 없음', 'http://127.0.0.1'],
    ['https 스킴', 'https://127.0.0.1:3000'],
    ['끝 슬래시', 'http://127.0.0.1:3000/'],
    ['경로 포함', 'http://127.0.0.1:3000/path'],
    ['userinfo 우회', 'http://127.0.0.1:3000@evil.example'],
    ['접미사 우회', 'http://127.0.0.1:3000.evil.example'],
    ['접두사 우회', 'http://evil.example.127.0.0.1:3000'],
    ['쉼표로 이은 목록', 'http://127.0.0.1:3000, http://evil.example'],
    ['허용 출처를 뒤에 둔 목록', 'http://evil.example, http://127.0.0.1:3000'],
    ['0.0.0.0', 'http://0.0.0.0:3000'],
    ['IPv6 루프백 (허용 목록에 없음)', 'http://[::1]:3000'],
  ])('%s: %j는 거부한다', (_label, origin) => {
    expectReject(evaluate('POST', { origin }), 'origin_mismatch');
  });

  it('Origin 헤더가 여러 번 와서 배열이면 합쳐 비교하므로 거부한다 (하나가 허용 출처여도)', () => {
    expectReject(evaluate('POST', { origin: [GOOD_ORIGIN, 'http://evil.example'] }), 'origin_mismatch');
    expectReject(evaluate('POST', { origin: [GOOD_ORIGIN, GOOD_ORIGIN] }), 'origin_mismatch');
  });

  it('Origin이 있으면 Sec-Fetch-Site는 보지 않는다 (허용 출처 + cross-site는 통과, 교차 출처 + same-origin은 거부)', () => {
    expect(evaluate('POST', { origin: GOOD_ORIGIN, 'sec-fetch-site': 'cross-site' })).toEqual({ ok: true });
    expectReject(evaluate('POST', { origin: 'http://evil.example', 'sec-fetch-site': 'same-origin' }), 'origin_mismatch');
  });

  it('허용 목록이 비어 있으면 어떤 Origin도 거부한다', () => {
    expectReject(evaluateMutationRequest({ method: 'POST', headers: { origin: GOOD_ORIGIN } }, new Set()), 'origin_mismatch');
  });
});

describe('evaluateMutationRequest: Origin이 없는 경우 (Sec-Fetch-Site)', () => {
  it.each(['same-origin', 'none', 'SAME-ORIGIN', ' None '])('%j는 통과한다', (value) => {
    for (const method of MUTATING_METHODS) {
      expect(evaluate(method, { 'sec-fetch-site': value })).toEqual({ ok: true });
    }
  });

  it.each(['cross-site', 'same-site', 'CROSS-SITE', '', 'same-origin, cross-site', 'unknown'])('%j는 403 cross_site_fetch다', (value) => {
    expectReject(evaluate('POST', { 'sec-fetch-site': value }), 'cross_site_fetch');
  });

  it.each(MUTATING_METHODS)('%s: 두 헤더가 모두 없으면(헤더 없는 curl) 403 cross_site_fetch다', (method) => {
    const decision = evaluate(method, {});

    expectReject(decision, 'cross_site_fetch');
    expect(decision).toMatchObject({ body: FORBIDDEN_BODY });
  });

  it('Sec-Fetch-Site가 배열이면 거부한다', () => {
    expectReject(evaluate('POST', { 'sec-fetch-site': ['same-origin', 'same-origin'] }), 'cross_site_fetch');
  });
});

describe('evaluateMutationRequest: 본문과 Content-Type (AC2.2)', () => {
  const sameOrigin = { 'sec-fetch-site': 'same-origin' } as const;

  it.each([
    'text/plain',
    'text/plain;charset=UTF-8',
    'application/x-www-form-urlencoded',
    'multipart/form-data; boundary=example',
    'application/xml',
    'text/json',
    'application/jsonx',
    'application/json-patch+json',
    'application/vnd.example+json',
    '',
  ])('본문이 있고 Content-Type이 %j이면 415다', (contentType) => {
    const decision = evaluate('POST', { ...sameOrigin, origin: GOOD_ORIGIN, 'content-length': '12', 'content-type': contentType });

    expectReject(decision, 'unsupported_media_type');
    expect(decision).toMatchObject({ body: UNSUPPORTED_MEDIA_TYPE_BODY });
  });

  it('본문이 있는데 Content-Type이 없으면 415다', () => {
    expectReject(evaluate('POST', { origin: GOOD_ORIGIN, 'content-length': '2' }), 'unsupported_media_type');
  });

  it('Transfer-Encoding(chunked) 본문은 Content-Length가 없어도 본문이 있다고 보고 Content-Type을 요구한다', () => {
    expectReject(evaluate('PUT', { origin: GOOD_ORIGIN, 'transfer-encoding': 'chunked' }), 'unsupported_media_type');
    expectReject(evaluate('PUT', { origin: GOOD_ORIGIN, 'transfer-encoding': 'chunked', 'content-type': 'text/plain' }), 'unsupported_media_type');
    expect(evaluate('PUT', { origin: GOOD_ORIGIN, 'transfer-encoding': 'chunked', 'content-type': 'application/json' })).toEqual({ ok: true });
  });

  it.each(['application/json', 'application/json; charset=utf-8', 'application/json;charset=UTF-8', 'APPLICATION/JSON', '  application/json  ;x=y'])(
    'Content-Type %j는 JSON으로 인정한다',
    (contentType) => {
      for (const method of MUTATING_METHODS) {
        expect(evaluate(method, { origin: GOOD_ORIGIN, 'content-length': '2', 'content-type': contentType })).toEqual({ ok: true });
      }
    },
  );

  it('본문이 없으면(Content-Length 없음 또는 0) Content-Type이 없어도 통과한다 (본문 없는 DELETE)', () => {
    expect(evaluate('DELETE', { origin: GOOD_ORIGIN })).toEqual({ ok: true });
    expect(evaluate('DELETE', { origin: GOOD_ORIGIN, 'content-length': '0' })).toEqual({ ok: true });
    expect(evaluate('DELETE', sameOrigin)).toEqual({ ok: true });
  });

  it('본문이 없으면 JSON이 아닌 Content-Type이 있어도 통과한다 (Content-Type만으로 거부하지 않는다)', () => {
    expect(evaluate('POST', { origin: GOOD_ORIGIN, 'content-length': '0', 'content-type': 'text/plain' })).toEqual({ ok: true });
    expect(evaluate('DELETE', { origin: GOOD_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' })).toEqual({ ok: true });
  });

  it('교차 출처 + JSON이 아닌 본문이면 415가 아니라 403이 먼저다', () => {
    expectReject(evaluate('POST', { origin: 'http://evil.example', 'content-length': '5', 'content-type': 'text/plain' }), 'origin_mismatch');
    expectReject(evaluate('POST', { 'content-length': '5', 'content-type': 'text/plain' }), 'cross_site_fetch');
  });

  it('GET/HEAD/OPTIONS는 본문과 Content-Type을 검사하지 않는다', () => {
    expect(evaluate('GET', { 'content-length': '5', 'content-type': 'text/plain' })).toEqual({ ok: true });
  });
});

describe('sanitizeHeaderForLog', () => {
  it('값이 없으면 (missing)이다', () => {
    expect(sanitizeHeaderForLog(undefined)).toBe('(missing)');
  });

  it('안전한 문자(영숫자 . : / [ ] -)는 그대로 둔다', () => {
    expect(sanitizeHeaderForLog('http://evil-host.example:8080')).toBe('http://evil-host.example:8080');
    expect(sanitizeHeaderForLog('http://[::1]:3000')).toBe('http://[::1]:3000');
  });

  it('공백, 따옴표, 중괄호, 개행, 제어 문자, 비 ASCII, 쉼표, @는 ?로 바꾼다', () => {
    expect(sanitizeHeaderForLog('a b"c{d}e\nf\u0000g,h@i한')).toBe('a?b?c?d?e?f?g?h?i?');
  });

  it('64자까지는 그대로, 65자부터는 64자로 자르고 ...을 붙인다', () => {
    expect(sanitizeHeaderForLog('a'.repeat(64))).toBe('a'.repeat(64));
    expect(sanitizeHeaderForLog('a'.repeat(65))).toBe(`${'a'.repeat(64)}...`);
    expect(sanitizeHeaderForLog('a'.repeat(100_000))).toHaveLength(67);
  });

  it('JSON 로그를 깨뜨릴 문자가 남지 않는다', () => {
    expect(sanitizeHeaderForLog('x"}\n{"level":60,"msg":"forged"}')).not.toMatch(/["{}\n\s]/);
  });
});

describe('registerMutationGuard (Fastify 훅)', () => {
  const instances: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(instances.splice(0).map((instance) => instance.close()));
  });

  async function build(allowedHosts: readonly string[] = ALLOWED_HOSTS) {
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
    registerMutationGuard(app, allowedHosts, logger);
    const handler = vi.fn(() => ({ ok: true }));
    for (const url of ['/ping', '/api/personas', '/api/personas/:id']) {
      app.get(url, handler);
      app.options(url, handler);
      app.post(url, handler);
      app.put(url, handler);
      app.patch(url, handler);
      app.delete(url, handler);
    }
    await app.ready();
    instances.push(app);
    return { app, handler, logs };
  }

  it.each(MUTATING_METHODS)('%s: 교차 출처는 핸들러를 호출하지 않고 403 ApiError를 보낸다', async (method) => {
    const { app, handler } = await build();

    const response = await app.inject({ method, url: '/ping', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, payload: '{}' });

    expect(response.statusCode).toBe(403);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(JSON.parse(response.body)).toEqual(FORBIDDEN_BODY);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(MUTATING_METHODS)('%s: 허용 출처는 핸들러까지 도달한다', async (method) => {
    const { app, handler } = await build();

    const response = await app.inject({ method, url: '/ping', headers: { origin: GOOD_ORIGIN } });

    expect(response.statusCode).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('Origin 없이 Sec-Fetch-Site: cross-site, same-site, 헤더 없음은 403, same-origin/none은 통과한다', async () => {
    const { app, handler } = await build();

    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, {}]) {
      const response = await app.inject({ method: 'POST', url: '/ping', headers });
      expect(response.statusCode, JSON.stringify(headers)).toBe(403);
    }
    expect(handler).not.toHaveBeenCalled();
    for (const value of ['same-origin', 'none']) {
      const response = await app.inject({ method: 'POST', url: '/ping', headers: { 'sec-fetch-site': value } });
      expect(response.statusCode, value).toBe(200);
    }
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('JSON이 아닌 본문(text/plain, x-www-form-urlencoded)은 핸들러 전에 415 ApiError다', async () => {
    const { app, handler } = await build();

    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded']) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/personas',
        headers: { origin: GOOD_ORIGIN, 'content-type': contentType },
        payload: 'name=example',
      });
      expect(response.statusCode, contentType).toBe(415);
      expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
      expect(JSON.parse(response.body)).toEqual(UNSUPPORTED_MEDIA_TYPE_BODY);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('Content-Type 없는 본문도 415다', async () => {
    const { app, handler } = await build();

    const response = await app.inject({ method: 'POST', url: '/ping', headers: { origin: GOOD_ORIGIN }, payload: Buffer.from('raw') });

    expect(response.statusCode).toBe(415);
    expect(handler).not.toHaveBeenCalled();
  });

  it('application/json; charset=utf-8 본문은 통과하고 Content-Type 없는 본문 없는 DELETE도 통과한다', async () => {
    const { app, handler } = await build();

    const json = await app.inject({
      method: 'POST',
      url: '/ping',
      headers: { origin: GOOD_ORIGIN, 'content-type': 'application/json; charset=utf-8' },
      payload: '{"name":"example"}',
    });
    const bodyless = await app.inject({ method: 'DELETE', url: '/api/personas/abc', headers: { origin: GOOD_ORIGIN } });

    expect(json.statusCode).toBe(200);
    expect(bodyless.statusCode).toBe(200);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('GET, HEAD, OPTIONS는 교차 출처 Origin과 Sec-Fetch-Site: cross-site에도 영향받지 않는다', async () => {
    const { app, handler } = await build();

    for (const method of ['GET', 'HEAD', 'OPTIONS'] as const) {
      const response = await app.inject({ method, url: '/ping', headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' } });
      expect(response.statusCode, method).toBe(200);
    }
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('등록되지 않은 경로의 변경 요청도 404가 아니라 403/415이고 GET은 404다 (접두사 정규화 우회 방지)', async () => {
    const { app } = await build();

    const forbidden = await app.inject({ method: 'POST', url: '/api//personas', headers: { origin: 'http://evil.example' } });
    const forbiddenUnknown = await app.inject({ method: 'DELETE', url: '/nope', headers: {} });
    const unsupported = await app.inject({
      method: 'POST',
      url: '/nope',
      headers: { origin: GOOD_ORIGIN, 'content-type': 'text/plain' },
      payload: 'x',
    });
    const allowedUnknown = await app.inject({ method: 'POST', url: '/nope', headers: { origin: GOOD_ORIGIN } });
    const getUnknown = await app.inject({ method: 'GET', url: '/nope' });

    expect(forbidden.statusCode).toBe(403);
    expect(forbiddenUnknown.statusCode).toBe(403);
    expect(unsupported.statusCode).toBe(415);
    expect(allowedUnknown.statusCode).toBe(404);
    expect(getUnknown.statusCode).toBe(404);
  });

  it('허용 Host 목록이 비어 있으면 Origin이 있는 변경 요청은 모두 403이다', async () => {
    const { app } = await build([]);

    const response = await app.inject({ method: 'POST', url: '/ping', headers: { origin: GOOD_ORIGIN } });

    expect(response.statusCode).toBe(403);
  });

  it('거부 시 경고 로그 한 줄을 남기고 method, origin, secFetchSite, reason만 담는다', async () => {
    const { app, logs } = await build();

    await app.inject({ method: 'POST', url: '/ping', headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site', 'x-example-secret': 'example-secret' } });

    expect(logs).toHaveLength(1);
    const record: unknown = JSON.parse(logs[0] ?? '{}');
    expect(record).toMatchObject({
      level: 40,
      method: 'POST',
      origin: 'http://evil.example',
      secFetchSite: 'cross-site',
      reason: 'origin_mismatch',
      msg: 'rejected mutation request',
    });
    expect(logs[0]).not.toContain('example-secret');
  });

  it('Origin이 없으면 (missing)으로, 415는 reason unsupported_media_type으로 기록한다', async () => {
    const { app, logs } = await build();

    await app.inject({ method: 'DELETE', url: '/ping' });
    await app.inject({ method: 'POST', url: '/ping', headers: { origin: GOOD_ORIGIN, 'content-type': 'text/plain' }, payload: 'x' });

    expect(JSON.parse(logs[0] ?? '{}')).toMatchObject({ origin: '(missing)', secFetchSite: '(missing)', reason: 'cross_site_fetch' });
    expect(JSON.parse(logs[1] ?? '{}')).toMatchObject({ origin: GOOD_ORIGIN, reason: 'unsupported_media_type' });
  });

  it('로그의 Origin은 정제되고 길이가 제한되어 로그 주입이 불가능하다', async () => {
    const { app, logs } = await build();
    const hostile = 'http://evil.example/"};{"level":60,"msg":"forged"}<script>';

    await app.inject({ method: 'POST', url: '/ping', headers: { origin: hostile, 'sec-fetch-site': `x${'y'.repeat(500)}` } });

    expect(logs).toHaveLength(1);
    const raw = logs[0] ?? '';
    expect(raw).not.toContain(hostile);
    expect(raw).not.toContain('<script>');
    const record = z.object({ level: z.number(), msg: z.string(), origin: z.string(), secFetchSite: z.string() }).parse(JSON.parse(raw));
    expect(record).toMatchObject({ level: 40, msg: 'rejected mutation request' });
    expect(record.origin.startsWith('http://evil.example/')).toBe(true);
    expect(record.origin).not.toMatch(/["{}<>;,\s]/);
    expect(record).toMatchObject({ secFetchSite: `x${'y'.repeat(63)}...` });
  });

  it('허용된 요청은 로그를 남기지 않는다', async () => {
    const { app, logs } = await build();

    await app.inject({ method: 'POST', url: '/ping', headers: { origin: GOOD_ORIGIN } });
    await app.inject({ method: 'GET', url: '/ping' });

    expect(logs).toEqual([]);
  });
});
