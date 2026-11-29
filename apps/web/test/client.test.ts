import { z } from 'zod';
import { describe, expect, it } from 'vitest';

import { ApiClientError, fetchJson } from '../src/api/client';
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
