import { GenerationIdSchema, MessageIdSchema, SessionIdSchema } from '@lcc/shared';
import type { GenerationStreamEvent } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import { IDEMPOTENCY_KEY_HEADER_NAME, generationStreamPath, openGenerationStream, sendMessage, sessionMessagesPath } from '../src/api/chat';
import { ApiClientError } from '../src/api/client';

import { sseFrame, uuid } from './chat-support';
import { apiErrorResponse, jsonResponse, stubFetch } from './support';

// 채팅 API 클라이언트 (AC23, AC24, AC30): Idempotency-Key 헤더, 오류 분류, 스키마 검증, 스트림 이벤트 해석

const SESSION_ID = SessionIdSchema.parse(uuid());
const GENERATION_ID = GenerationIdSchema.parse(uuid());
const KEY = 'example-idempotency-key-0001';

function accepted() {
  const assistantMessageId = MessageIdSchema.parse(uuid());
  return { generationId: assistantMessageId, userMessageId: MessageIdSchema.parse(uuid()), assistantMessageId };
}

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

function metaData(generationId: string = GENERATION_ID) {
  return {
    generationId,
    userMessageId: uuid(),
    assistantMessageId: generationId,
    modelProfileId: 'qwen3-8b',
    context: { truncated: false, excludedCount: 0, firstIncludedMessageId: null },
  };
}

function streamResponse(body: string | ReadableStream<Uint8Array>, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } });
}

async function collect(response: Response | Promise<Response>, signal: AbortSignal = new AbortController().signal): Promise<readonly GenerationStreamEvent[]> {
  stubFetch(() => Promise.resolve(response));
  const events: GenerationStreamEvent[] = [];
  for await (const event of openGenerationStream(GENERATION_ID, signal)) {
    events.push(event);
  }
  return events;
}

describe('경로', () => {
  it('전송과 스트림 경로를 만든다', () => {
    expect(sessionMessagesPath(SESSION_ID)).toBe(`/api/sessions/${SESSION_ID}/messages`);
    expect(generationStreamPath(GENERATION_ID)).toBe(`/api/generations/${GENERATION_ID}/stream`);
    expect(IDEMPOTENCY_KEY_HEADER_NAME).toBe('Idempotency-Key');
  });
});

describe('sendMessage', () => {
  it('POST로 {content}를 보내고 Idempotency-Key 헤더를 붙인다 (Accept/Content-Type은 클라이언트가 정한다)', async () => {
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse(accepted(), 202)));

    await sendMessage(SESSION_ID, '안녕하세요', KEY);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] ?? [];
    expect(path).toBe(`/api/sessions/${SESSION_ID}/messages`);
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ 'Idempotency-Key': KEY, Accept: 'application/json', 'Content-Type': 'application/json' });
    expect(init?.body).toBe(JSON.stringify({ content: '안녕하세요' }));
  });

  it('202(새 생성)와 200(같은 키의 재전송)을 같은 본문으로 처리한다', async () => {
    const body = accepted();
    stubFetch(() => Promise.resolve(jsonResponse(body, 202)));
    await expect(sendMessage(SESSION_ID, 'a', KEY)).resolves.toEqual(body);

    stubFetch(() => Promise.resolve(jsonResponse(body, 200)));
    await expect(sendMessage(SESSION_ID, 'a', KEY)).resolves.toEqual(body);
  });

  it('signal을 전달한다', async () => {
    const controller = new AbortController();
    const fetchMock = stubFetch(() => Promise.resolve(jsonResponse(accepted(), 202)));

    await sendMessage(SESSION_ID, 'a', KEY, controller.signal);

    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  it.each([
    [400, 'VALIDATION_FAILED'],
    [404, 'NOT_FOUND'],
    [409, 'GENERATION_IN_PROGRESS'],
    [422, 'CONTEXT_OVERFLOW'],
    [503, 'SERVICE_UNAVAILABLE'],
  ])('%i 응답은 ApiClientError(kind=http)이며 상태와 서버 오류 본문을 담는다', async (status, code) => {
    stubFetch(() => Promise.resolve(apiErrorResponse(status, code, 'example message')));

    const error = await catchClientError(() => sendMessage(SESSION_ID, 'a', KEY));

    expect(error).toMatchObject({ kind: 'http', status });
    expect(error.apiError?.error).toMatchObject({ code, message: 'example message' });
  });

  it('본문이 ApiError 형식이 아닌 오류 응답도 kind=http이다 (apiError 없음)', async () => {
    stubFetch(() => Promise.resolve(new Response('<html>bad gateway</html>', { status: 502 })));

    const error = await catchClientError(() => sendMessage(SESSION_ID, 'a', KEY));

    expect(error).toMatchObject({ kind: 'http', status: 502, apiError: undefined });
  });

  it('연결 실패는 kind=network이다', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    await expect(sendMessage(SESSION_ID, 'a', KEY)).rejects.toMatchObject({ name: 'ApiClientError', kind: 'network' });
  });

  it('응답이 스키마와 다르면 kind=schema이다 (ID 누락, 형식 오류, JSON 아님)', async () => {
    const body = accepted();
    stubFetch(() => Promise.resolve(jsonResponse({ generationId: body.generationId }, 202)));
    await expect(sendMessage(SESSION_ID, 'a', KEY)).rejects.toMatchObject({ kind: 'schema' });

    stubFetch(() => Promise.resolve(jsonResponse({ ...body, userMessageId: 'not-a-uuid' }, 202)));
    await expect(sendMessage(SESSION_ID, 'a', KEY)).rejects.toMatchObject({ kind: 'schema' });

    stubFetch(() => Promise.resolve(new Response('not json', { status: 202 })));
    await expect(sendMessage(SESSION_ID, 'a', KEY)).rejects.toMatchObject({ kind: 'schema' });
  });
});

describe('openGenerationStream', () => {
  it('GET으로 Accept: text/event-stream과 signal을 보낸다', async () => {
    const controller = new AbortController();
    const events: GenerationStreamEvent[] = [];
    const mock = stubFetch(() => Promise.resolve(streamResponse(sseFrame('token', { text: 'a' }, 0))));
    for await (const event of openGenerationStream(GENERATION_ID, controller.signal)) {
      events.push(event);
    }
    expect(events).toHaveLength(1);
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock.mock.calls[0]?.[0]).toBe(`/api/generations/${GENERATION_ID}/stream`);
    expect(mock.mock.calls[0]?.[1]).toEqual({ headers: { Accept: 'text/event-stream' }, signal: controller.signal });
  });

  it('meta/token/done 이벤트를 검증해 차례로 돌려준다 (token id는 숫자로 바뀐다)', async () => {
    const meta = metaData();
    const body = [
      sseFrame('meta', meta),
      sseFrame('token', { text: '안' }, 0),
      sseFrame('token', { text: '녕' }, 1),
      sseFrame('done', { finishReason: 'stop', promptTokens: null, completionTokens: 2 }, 2),
    ].join('');

    const events = await collect(streamResponse(body));

    expect(events).toEqual([
      { event: 'meta', data: meta },
      { event: 'token', id: 0, data: { text: '안' } },
      { event: 'token', id: 1, data: { text: '녕' } },
      { event: 'done', id: 2, data: { finishReason: 'stop', promptTokens: null, completionTokens: 2 } },
    ]);
  });

  it('error/cancelled/blocked 종료 이벤트도 해석한다', async () => {
    const body = [
      sseFrame('error', { code: 'timeout', message: 'x' }, 0),
      sseFrame('cancelled', {}, 1),
      sseFrame('blocked', { reason: 'example' }, 2),
    ].join('');

    const events = await collect(streamResponse(body));

    expect(events.map((event) => event.event)).toEqual(['error', 'cancelled', 'blocked']);
  });

  it('프레임이 청크 경계에서 잘려도 같은 이벤트를 돌려준다', async () => {
    const meta = metaData();
    const text = sseFrame('meta', meta) + sseFrame('token', { text: '안녕' }, 0);
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < bytes.length; index += 1) {
          controller.enqueue(bytes.slice(index, index + 1));
        }
        controller.close();
      },
    });

    const events = await collect(streamResponse(body));

    expect(events).toEqual([
      { event: 'meta', data: meta },
      { event: 'token', id: 0, data: { text: '안녕' } },
    ]);
  });

  it('알 수 없는 이벤트 이름과 하트비트 주석은 건너뛴다', async () => {
    const body = `: ping\n\nevent: future-kind\ndata: {"x":1}\n\n${sseFrame('token', { text: 'a' }, 0)}`;

    const events = await collect(streamResponse(body));

    expect(events).toEqual([{ event: 'token', id: 0, data: { text: 'a' } }]);
  });

  it('알려진 이벤트의 JSON이 깨졌으면 kind=schema 오류이다', async () => {
    const body = 'id: 0\nevent: token\ndata: {broken\n\n';

    const error = await catchClientError(() => collect(streamResponse(body)));

    expect(error.kind).toBe('schema');
  });

  it('알려진 이벤트의 데이터가 스키마와 다르면 kind=schema 오류이다 (필드 누락, 잘못된 값)', async () => {
    for (const body of [
      sseFrame('token', { wrong: 1 }, 0),
      sseFrame('done', { finishReason: 'cancelled', promptTokens: null, completionTokens: 0 }, 0),
      sseFrame('error', { code: 'not-a-code', message: 'x' }, 0),
      sseFrame('meta', { generationId: 'x' }),
    ]) {
      const error = await catchClientError(() => collect(streamResponse(body)));
      expect(error.kind, body).toBe('schema');
    }
  });

  it('token에 id가 없거나 숫자가 아니면 kind=schema 오류이다', async () => {
    for (const body of ['event: token\ndata: {"text":"a"}\n\n', 'id: abc\nevent: token\ndata: {"text":"a"}\n\n', 'id: -1\nevent: token\ndata: {"text":"a"}\n\n']) {
      const error = await catchClientError(() => collect(streamResponse(body)));
      expect(error.kind, body).toBe('schema');
    }
  });

  it('404(GENERATION_NOT_FOUND)는 kind=http 오류이고 서버 오류 본문을 담는다', async () => {
    const error = await catchClientError(() => collect(apiErrorResponse(404, 'GENERATION_NOT_FOUND', 'Generation not found')));

    expect(error).toMatchObject({ kind: 'http', status: 404 });
    expect(error.apiError?.error.code).toBe('GENERATION_NOT_FOUND');
  });

  it.each([429, 503])('%i 응답도 kind=http 오류이다', async (status) => {
    const error = await catchClientError(() => collect(apiErrorResponse(status, 'TOO_MANY_REQUESTS', 'busy')));

    expect(error).toMatchObject({ kind: 'http', status });
  });

  it('연결 자체가 실패하면 kind=network 오류이다', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    const error = await catchClientError(async () => {
      for await (const event of openGenerationStream(GENERATION_ID, new AbortController().signal)) {
        expect(event).toBeUndefined();
      }
    });

    expect(error.kind).toBe('network');
  });

  it('읽는 도중 연결이 끊기면 kind=network 오류이다 (이미 받은 이벤트는 돌려준 뒤)', async () => {
    let source: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
      },
    });
    stubFetch(() => Promise.resolve(streamResponse(body)));
    const received: GenerationStreamEvent[] = [];

    const error = await catchClientError(async () => {
      const iterator = openGenerationStream(GENERATION_ID, new AbortController().signal);
      source?.enqueue(new TextEncoder().encode(sseFrame('token', { text: 'a' }, 0)));
      const first = await iterator.next();
      if (first.done !== true) {
        received.push(first.value);
      }
      const pending = iterator.next();
      source?.error(new TypeError('network error'));
      await pending;
    });

    expect(received).toHaveLength(1);
    expect(error.kind).toBe('network');
  });

  it('본문이 없는 2xx 응답은 kind=schema 오류이다', async () => {
    const error = await catchClientError(() => collect(new Response(null, { status: 200 })));

    expect(error.kind).toBe('schema');
  });

  it('signal이 중단되면 network로 바꾸지 않고 중단 사유를 그대로 던진다', async () => {
    const controller = new AbortController();
    const reason = new Error('사용자가 화면을 떠남');
    const body = new ReadableStream<Uint8Array>({
      start() {
        // 열어 둔 채 아무것도 보내지 않는다
      },
    });
    stubFetch(() => Promise.resolve(streamResponse(body)));
    const iterator = openGenerationStream(GENERATION_ID, controller.signal);

    const pending = iterator.next();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
  });

  it('종료 이벤트 없이 본문이 끝나면 오류 없이 이벤트가 끝난다 (호출자가 끊김으로 판단한다)', async () => {
    const events = await collect(streamResponse(sseFrame('token', { text: 'a' }, 0)));

    expect(events.map((event) => event.event)).toEqual(['token']);
  });
});
