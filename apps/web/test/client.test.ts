import { z } from 'zod';
import { describe, expect, it, vi } from 'vitest';

import { ApiClientError, fetchJson, openEventStream, sendJson, sendNoContent } from '../src/api/client';
import { fetchHealth } from '../src/api/health';
import { healthResponse, jsonResponse, stubFetch } from './support';

const ItemSchema = z.object({ id: z.number(), name: z.string() });

async function catchClientError(run: () => Promise<unknown>): Promise<ApiClientError> {
  try {
    await run();
  } catch (error: unknown) {
    if (error instanceof ApiClientError) {
      return error;
    }
    throw error;
  }
  throw new Error('expected ApiClientError');
}

describe('fetchJson', () => {
  it('2xx JSON을 스키마로 검증한 값으로 돌려주고 알 수 없는 키는 제거한다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a', extra: true })));

    await expect(fetchJson('/api/x', ItemSchema)).resolves.toEqual({ id: 1, name: 'a' });
  });

  it('요청에 Accept: application/json 헤더와 signal을 넣는다', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a' })));
    const controller = new AbortController();

    await fetchJson('/api/x', ItemSchema, { signal: controller.signal });

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/x');
    expect(fetchMock.mock.calls[0]?.[1]).toEqual({ headers: { Accept: 'application/json' }, signal: controller.signal });
  });

  it('fetch 자체가 실패하면 kind=network이고 원인을 cause로 보존한다', async () => {
    const cause = new TypeError('Failed to fetch');
    stubFetch(() => Promise.reject(cause));

    const error = await catchClientError(() => fetchJson('/api/x', ItemSchema));

    expect(error).toMatchObject({ name: 'ApiClientError', kind: 'network', status: undefined, apiError: undefined });
    expect(error.cause).toBe(cause);
    expect(error.message).toBe('Request to /api/x failed');
  });

  it('요청이 중단되면(AbortError) kind=network이다', async () => {
    stubFetch(() => Promise.reject(new DOMException('aborted', 'AbortError')));

    const error = await catchClientError(() => fetchJson('/api/x', ItemSchema));

    expect(error.kind).toBe('network');
  });

  it('비정상 상태 코드 + ApiError 본문이면 kind=http이고 apiError를 담는다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ error: { code: 'VALIDATION_FAILED', message: 'bad', details: [{ path: 'a', message: 'x' }] } }, 400)));

    const error = await catchClientError(() => fetchJson('/api/x', ItemSchema));

    expect(error.kind).toBe('http');
    expect(error.status).toBe(400);
    expect(error.apiError).toEqual({ error: { code: 'VALIDATION_FAILED', message: 'bad', details: [{ path: 'a', message: 'x' }] } });
  });

  it('비정상 상태 코드 + ApiError가 아닌 본문(프록시 오류)이면 kind=http이고 apiError가 없다', async () => {
    stubFetch(() => Promise.resolve(new Response('Bad Gateway', { status: 502, headers: { 'content-type': 'text/plain' } })));

    const error = await catchClientError(() => fetchJson('/api/x', ItemSchema));

    expect(error).toMatchObject({ kind: 'http', status: 502, apiError: undefined });
  });

  it('비정상 상태 코드 + JSON이지만 ApiError 형식이 아니면 apiError가 없다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ message: 'nope' }, 500)));

    const error = await catchClientError(() => fetchJson('/api/x', ItemSchema));

    expect(error).toMatchObject({ kind: 'http', status: 500, apiError: undefined });
  });

  it('acceptStatuses에 포함된 상태 코드는 본문을 정상 응답으로 해석한다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ id: 2, name: 'b' }, 503)));

    await expect(fetchJson('/api/x', ItemSchema, { acceptStatuses: [503] })).resolves.toEqual({ id: 2, name: 'b' });
  });

  it('acceptStatuses에 없는 상태 코드는 본문이 스키마에 맞아도 http 오류다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ id: 2, name: 'b' }, 500)));

    const error = await catchClientError(() => fetchJson('/api/x', ItemSchema, { acceptStatuses: [503] }));

    expect(error.kind).toBe('http');
  });

  it('2xx인데 JSON이 아니면 kind=schema다', async () => {
    stubFetch(() => Promise.resolve(new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } })));

    const error = await catchClientError(() => fetchJson('/api/x', ItemSchema));

    expect(error).toMatchObject({ kind: 'schema', status: 200, message: 'Response from /api/x is not valid JSON' });
  });

  it('2xx인데 스키마와 다르면 kind=schema이고 zod 오류를 cause로 담는다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ id: 'one', name: 3 })));

    const error = await catchClientError(() => fetchJson('/api/x', ItemSchema));

    expect(error.kind).toBe('schema');
    expect(error.cause).toBeInstanceOf(z.ZodError);
  });

  it('acceptStatuses에 포함된 503이지만 본문이 JSON이 아니면 kind=schema다', async () => {
    stubFetch(() => Promise.resolve(new Response('oops', { status: 503 })));

    const error = await catchClientError(() => fetchJson('/api/x', ItemSchema, { acceptStatuses: [503] }));

    expect(error.kind).toBe('schema');
  });
});

describe('fetchHealth', () => {
  it('200과 503 본문을 HealthResponse로 받아들인다', async () => {
    stubFetch(
      () => Promise.resolve(jsonResponse(healthResponse())),
      () => Promise.resolve(jsonResponse(healthResponse({ status: 'down' }), 503)),
    );

    expect((await fetchHealth()).status).toBe('ok');
    expect((await fetchHealth()).status).toBe('down');
  });

  it('404/500은 오류로 던진다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ error: { code: 'NOT_FOUND', message: 'x' } }, 404)));

    const error = await catchClientError(() => fetchHealth());

    expect(error).toMatchObject({ kind: 'http', status: 404 });
  });

  it('AbortSignal을 전달한다', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse(healthResponse())));
    const controller = new AbortController();

    await fetchHealth(controller.signal);

    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });
});

describe('sendJson', () => {
  it('본문이 있으면 JSON으로 직렬화하고 Content-Type: application/json을 보낸다 (fetchJson의 GET 요청 형태는 그대로)', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a' }, 201)));

    await expect(sendJson('/api/x', ItemSchema, { method: 'POST', body: { name: '예시' } })).resolves.toEqual({ id: 1, name: 'a' });

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/x');
    expect(fetchMock.mock.calls[0]?.[1]).toEqual({
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{"name":"예시"}',
      signal: null,
    });
  });

  it.each(['POST', 'PATCH', 'PUT'] as const)('%s 메서드를 그대로 보낸다', async (method) => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a' })));

    await sendJson('/api/x', ItemSchema, { method, body: { name: 'a' } });

    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe(method);
  });

  it('본문이 없으면 Content-Type과 body를 보내지 않는다 (서버는 JSON Content-Type + 빈 본문을 400으로 거부한다)', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a' })));

    await sendJson('/api/x', ItemSchema, { method: 'POST' });

    expect(fetchMock.mock.calls[0]?.[1]).toEqual({ method: 'POST', headers: { Accept: 'application/json' }, signal: null });
    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty('body');
  });

  it('빈 객체와 false 같은 falsy 본문도 본문으로 보낸다 (undefined만 본문 없음)', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a' })));

    await sendJson('/api/x', ItemSchema, { method: 'PATCH', body: {} });
    await sendJson('/api/x', ItemSchema, { method: 'PATCH', body: false });

    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ body: '{}', headers: { 'Content-Type': 'application/json' } });
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ body: 'false', headers: { 'Content-Type': 'application/json' } });
  });

  it('signal을 전달한다', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a' })));
    const controller = new AbortController();

    await sendJson('/api/x', ItemSchema, { method: 'PATCH', body: {}, signal: controller.signal });

    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  it('응답은 스키마로 검증하고 알 수 없는 키는 제거한다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a', extra: true }, 201)));

    await expect(sendJson('/api/x', ItemSchema, { method: 'POST', body: {} })).resolves.toEqual({ id: 1, name: 'a' });
  });

  it('스키마와 다른 2xx 응답은 kind=schema다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ id: 'x' })));

    const error = await catchClientError(() => sendJson('/api/x', ItemSchema, { method: 'POST', body: {} }));

    expect(error).toMatchObject({ kind: 'schema', status: 200 });
  });

  it('4xx + ApiError 본문은 kind=http이고 apiError(details 포함)를 담는다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ error: { code: 'VALIDATION_FAILED', message: 'bad', details: [{ path: 'name', message: '이름을 입력하세요.' }] } }, 400)));

    const error = await catchClientError(() => sendJson('/api/x', ItemSchema, { method: 'POST', body: {} }));

    expect(error).toMatchObject({ kind: 'http', status: 400 });
    expect(error.apiError?.error.details).toEqual([{ path: 'name', message: '이름을 입력하세요.' }]);
  });

  it('403/409/415 등 상태 코드를 그대로 status에 담는다', async () => {
    for (const status of [403, 404, 409, 415]) {
      stubFetch(() => Promise.resolve(jsonResponse({ error: { code: 'X', message: 'x' } }, status)));
      const error = await catchClientError(() => sendJson('/api/x', ItemSchema, { method: 'POST', body: {} }));
      expect(error, String(status)).toMatchObject({ kind: 'http', status });
    }
  });

  it('상태 503은 fetchJson과 달리 본문이 스키마에 맞아도 오류다 (acceptStatuses 없음)', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a' }, 503)));

    const error = await catchClientError(() => sendJson('/api/x', ItemSchema, { method: 'POST', body: {} }));

    expect(error.kind).toBe('http');
  });

  it('fetch 자체가 실패하면 kind=network이고 원인을 cause로 보존한다', async () => {
    const cause = new TypeError('Failed to fetch');
    stubFetch(() => Promise.reject(cause));

    const error = await catchClientError(() => sendJson('/api/x', ItemSchema, { method: 'POST', body: {} }));

    expect(error).toMatchObject({ kind: 'network', status: undefined });
    expect(error.cause).toBe(cause);
  });
});

describe('sendNoContent', () => {
  it('본문 없는 DELETE는 Content-Type과 body 없이 보내고 204면 undefined로 끝난다', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(new Response(null, { status: 204 })));

    await expect(sendNoContent('/api/x/1', { method: 'DELETE' })).resolves.toBeUndefined();

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/x/1');
    expect(fetchMock.mock.calls[0]?.[1]).toEqual({ method: 'DELETE', headers: { Accept: 'application/json' }, signal: null });
  });

  it('204 응답의 본문은 읽지 않는다', async () => {
    const response = new Response(null, { status: 204 });
    const json = vi.spyOn(response, 'json');
    const text = vi.spyOn(response, 'text');
    stubFetch(() => Promise.resolve(response));

    await sendNoContent('/api/x/1', { method: 'DELETE' });

    expect(json).not.toHaveBeenCalled();
    expect(text).not.toHaveBeenCalled();
  });

  it('body를 주면 JSON과 Content-Type을 보낸다', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(new Response(null, { status: 204 })));

    await sendNoContent('/api/x/1', { method: 'PUT', body: { a: 1 } });

    expect(fetchMock.mock.calls[0]?.[1]).toEqual({
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: '{"a":1}',
      signal: null,
    });
  });

  it('signal을 전달한다', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(new Response(null, { status: 204 })));
    const controller = new AbortController();

    await sendNoContent('/api/x/1', { method: 'DELETE', signal: controller.signal });

    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  it('404 + ApiError 본문은 kind=http, status=404이고 apiError를 담는다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ error: { code: 'NOT_FOUND', message: 'Persona not found' } }, 404)));

    const error = await catchClientError(() => sendNoContent('/api/x/1', { method: 'DELETE' }));

    expect(error).toMatchObject({ kind: 'http', status: 404 });
    expect(error.apiError).toEqual({ error: { code: 'NOT_FOUND', message: 'Persona not found' } });
  });

  it('ApiError가 아닌 오류 본문(프록시 502)이면 kind=http이고 apiError가 없다', async () => {
    stubFetch(() => Promise.resolve(new Response('Bad Gateway', { status: 502 })));

    const error = await catchClientError(() => sendNoContent('/api/x/1', { method: 'DELETE' }));

    expect(error).toMatchObject({ kind: 'http', status: 502, apiError: undefined });
  });

  it('2xx지만 204가 아니면(예: 200 + 본문) kind=schema다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ ok: true }, 200)));

    const error = await catchClientError(() => sendNoContent('/api/x/1', { method: 'DELETE' }));

    expect(error).toMatchObject({ kind: 'schema', status: 200 });
    expect(error.message).toContain('instead of 204');
  });

  it('fetch 자체가 실패하면 kind=network이다', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    const error = await catchClientError(() => sendNoContent('/api/x/1', { method: 'DELETE' }));

    expect(error.kind).toBe('network');
  });
});

describe('sendJson headers 옵션 (I6b, Idempotency-Key)', () => {
  it('추가 헤더를 보내되 Accept와 Content-Type은 클라이언트가 정한다 (덮어쓸 수 없다)', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a' })));

    await sendJson('/api/x', ItemSchema, {
      method: 'POST',
      body: { a: 1 },
      headers: { 'Idempotency-Key': 'example-key-00000001', Accept: 'text/plain', 'Content-Type': 'text/plain' },
    });

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({
      'Idempotency-Key': 'example-key-00000001',
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
  });

  it('헤더가 없으면 기존과 같다 (본문이 없으면 Content-Type도 없다)', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse({ id: 1, name: 'a' })));

    await sendJson('/api/x', ItemSchema, { method: 'POST' });

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toEqual({ Accept: 'application/json' });
  });
});

describe('openEventStream (I6b)', () => {
  it('2xx면 본문 스트림을 돌려주고 Accept: text/event-stream으로 요청한다', async () => {
    const controller = new AbortController();
    const fetchMock = stubFetch(() => Promise.resolve(new Response('data: x\n\n', { status: 200 })));

    const body = await openEventStream('/api/stream', controller.signal);

    expect(body).toBeInstanceOf(ReadableStream);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/stream');
    expect(fetchMock.mock.calls[0]?.[1]).toEqual({ headers: { Accept: 'text/event-stream' }, signal: controller.signal });
  });

  it('2xx가 아니면 JSON 오류 본문을 읽어 kind=http 오류를 던진다', async () => {
    stubFetch(() => Promise.resolve(jsonResponse({ error: { code: 'GENERATION_NOT_FOUND', message: 'Generation not found' } }, 404)));

    const error = await catchClientError(() => openEventStream('/api/stream', new AbortController().signal));

    expect(error).toMatchObject({ kind: 'http', status: 404 });
    expect(error.apiError?.error.code).toBe('GENERATION_NOT_FOUND');
  });

  it('오류 본문이 JSON이 아니어도 kind=http이다 (apiError 없음)', async () => {
    stubFetch(() => Promise.resolve(new Response('upstream down', { status: 502 })));

    const error = await catchClientError(() => openEventStream('/api/stream', new AbortController().signal));

    expect(error).toMatchObject({ kind: 'http', status: 502, apiError: undefined });
  });

  it('연결 실패는 kind=network이고 원인을 cause로 보존한다', async () => {
    const cause = new TypeError('Failed to fetch');
    stubFetch(() => Promise.reject(cause));

    const error = await catchClientError(() => openEventStream('/api/stream', new AbortController().signal));

    expect(error.kind).toBe('network');
    expect(error.cause).toBe(cause);
  });

  it('본문이 없는 2xx 응답은 kind=schema이다', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 200 })));

    const error = await catchClientError(() => openEventStream('/api/stream', new AbortController().signal));

    expect(error.kind).toBe('schema');
  });
});
