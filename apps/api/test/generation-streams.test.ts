import { randomUUID } from 'node:crypto';

import { API_ERROR_CODES, GenerationIdSchema, ModelProfileIdSchema, UserIdSchema, newMessageId } from '@lcc/shared';
import type { GenerationId, GenerationMetaEvent } from '@lcc/shared';
import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { pino } from 'pino';
import type { Logger } from 'pino';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiHttpException } from '../src/common/api-http.exception.js';
import { GenerationRegistry } from '../src/chat/generation-registry.js';
import { GENERATION_MAX_SUBSCRIBERS, InMemoryGenerationBuffer } from '../src/chat/in-memory-generation-buffer.js';
import { GENERATION_NOT_FOUND_MESSAGE, GenerationStreams, TOO_MANY_STREAMS_MESSAGE } from '../src/chat/generation-streams.js';
import { SSE_HEARTBEAT_FRAME } from '../src/chat/sse.js';
import { openSse, parseSseFrames } from './chat-support.js';
import { buildEnv } from './support.js';

// GET /api/generations/:id/stream 처리 (AC11, AC14, AC15): bare Fastify 서버 + 실제 소켓으로 hijack 전 404/429, meta 먼저, 재생,
// 종료 뒤 end, HEAD, 하트비트(setInterval만 fake timers), 구독 해제, 연결 종료는 생성에 영향 없음, closeAll

const OWNER = UserIdSchema.parse(randomUUID());
const USAGE = { promptTokens: 5, promptCachedTokens: null, completionTokens: 2, promptEvalMs: null, evalMs: null, totalMs: null };

interface Harness {
  readonly app: FastifyInstance;
  readonly url: string;
  readonly streams: GenerationStreams;
  readonly registry: GenerationRegistry;
  readonly buffer: InMemoryGenerationBuffer;
  readonly warnings: Record<string, unknown>[];
}

const apps: FastifyInstance[] = [];

function warningLogger(warnings: Record<string, unknown>[]): Logger {
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (line !== '') {
          const parsed: unknown = JSON.parse(line);
          if (typeof parsed === 'object' && parsed !== null) {
            warnings.push(Object.fromEntries(Object.entries(parsed)));
          }
        }
      }
      callback();
    },
  });
  return pino({ level: 'warn' }, sink);
}

async function start(heartbeatMs = 1000): Promise<Harness> {
  const warnings: Record<string, unknown>[] = [];
  const buffer = new InMemoryGenerationBuffer(60_000);
  const registry = new GenerationRegistry();
  const streams = new GenerationStreams(buffer, buildEnv({ SSE_HEARTBEAT_INTERVAL_MS: String(heartbeatMs) }), warningLogger(warnings), registry);
  const app = fastify();
  app.get<{ Params: { id: string } }>('/stream/:id', async (request, reply) => {
    try {
      await streams.serve(OWNER, GenerationIdSchema.parse(request.params.id), request, reply);
    } catch (error: unknown) {
      // 서버의 ApiExceptionFilter와 같은 역할: hijack 전 오류는 JSON으로 응답한다
      if (error instanceof ApiHttpException) {
        return reply.code(error.getStatus()).send(error.body);
      }
      throw error;
    }
    return undefined;
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  apps.push(app);
  const address = app.server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return { app, url: `http://127.0.0.1:${String(port)}`, streams, buffer, registry, warnings };
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function open(buffer: InMemoryGenerationBuffer): GenerationId {
  const id = GenerationIdSchema.parse(randomUUID());
  const meta: GenerationMetaEvent = {
    generationId: id,
    userMessageId: newMessageId(),
    assistantMessageId: newMessageId(),
    modelProfileId: ModelProfileIdSchema.parse('qwen3-8b'),
    context: { truncated: false, excludedCount: 0, firstIncludedMessageId: null },
  };
  buffer.open(id, OWNER, meta);
  return id;
}

function finished(text: string): boolean {
  return text.includes('event: done') || text.includes('event: error');
}

describe('hijack 전 오류 (404/429는 JSON)', () => {
  it('없는 생성은 404 GENERATION_NOT_FOUND JSON이다', async () => {
    const h = await start();

    const response = await fetch(`${h.url}/stream/${randomUUID()}`);

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ error: { code: API_ERROR_CODES.GENERATION_NOT_FOUND, message: GENERATION_NOT_FOUND_MESSAGE } });
  });

  it('구독자 상한(10)을 넘으면 429 TOO_MANY_REQUESTS JSON이고, 연결이 닫히면 다시 구독할 수 있다', async () => {
    const h = await start();
    const id = open(h.buffer);
    const held = await Promise.all(Array.from({ length: GENERATION_MAX_SUBSCRIBERS }, () => openSse(`${h.url}/stream/${id}`)));
    await Promise.all(held.map((connection) => connection.waitFor((text) => text.includes('event: meta'))));

    const rejected = await fetch(`${h.url}/stream/${id}`);

    expect(held.every((connection) => connection.status === 200)).toBe(true);
    expect(rejected.status).toBe(429);
    expect(await rejected.json()).toEqual({ error: { code: API_ERROR_CODES.TOO_MANY_REQUESTS, message: TOO_MANY_STREAMS_MESSAGE } });

    held[0]?.close();
    await vi.waitFor(() => {
      expect(h.streams.openCount).toBe(GENERATION_MAX_SUBSCRIBERS - 1);
    });
    const again = await openSse(`${h.url}/stream/${id}`);
    expect(again.status).toBe(200);
    for (const connection of held) {
      connection.close();
    }
    again.close();
  });
});

describe('종료 창 (503)', () => {
  it('종료가 시작되면 새 스트림은 503 SERVICE_UNAVAILABLE JSON이고 hijack하지 않는다 (HEAD도 같다)', async () => {
    const h = await start();
    const id = open(h.buffer);
    h.registry.beginShutdown(new Error('stop'));

    const response = await fetch(`${h.url}/stream/${id}`);
    const head = await fetch(`${h.url}/stream/${id}`, { method: 'HEAD' });

    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ error: { code: API_ERROR_CODES.SERVICE_UNAVAILABLE, message: '서버가 종료되는 중입니다. 잠시 후 다시 시도하세요.' } });
    expect(head.status).toBe(503);
    expect(h.streams.openCount).toBe(0);
  });

  it('종료 전에 연결된 스트림은 종료가 시작돼도 closeAll이 끝낸다 (등록 뒤 await가 없다)', async () => {
    const h = await start();
    const id = open(h.buffer);
    const connection = await openSse(`${h.url}/stream/${id}`);
    await connection.waitFor((text) => text.includes('event: meta'));

    h.registry.beginShutdown(new Error('stop'));
    h.streams.closeAll();

    await vi.waitFor(() => {
      expect(connection.ended()).toBe(true);
    });
  });
});

describe('HEAD', () => {
  it('있는 생성: 200과 SSE 헤더만 보내고 본문은 없다 (구독 수에 넣지 않는다)', async () => {
    const h = await start();
    const id = open(h.buffer);

    const connection = await openSse(`${h.url}/stream/${id}`, { method: 'HEAD' });
    await connection.waitFor(() => false, 200).catch(() => undefined);

    expect(connection.status).toBe(200);
    expect(connection.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(connection.text()).toBe('');
    expect(h.streams.openCount).toBe(0);
    const held = await Promise.all(Array.from({ length: GENERATION_MAX_SUBSCRIBERS }, () => openSse(`${h.url}/stream/${id}`)));
    expect(held.every((entry) => entry.status === 200)).toBe(true);
    for (const entry of held) {
      entry.close();
    }
  });

  it('없는 생성: 404', async () => {
    const h = await start();

    const response = await fetch(`${h.url}/stream/${randomUUID()}`, { method: 'HEAD' });

    expect(response.status).toBe(404);
  });
});

describe('스트리밍', () => {
  it('응답 헤더: text/event-stream, no-cache/no-transform, x-accel-buffering no, CORS 헤더 없음', async () => {
    const h = await start();
    const id = open(h.buffer);
    h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: USAGE });

    const connection = await openSse(`${h.url}/stream/${id}`);
    await connection.waitFor(finished);

    expect(connection.status).toBe(200);
    expect(connection.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(connection.headers['cache-control']).toBe('no-cache, no-transform');
    expect(connection.headers['x-accel-buffering']).toBe('no');
    expect(Object.keys(connection.headers).some((name) => name.startsWith('access-control-'))).toBe(false);
  });

  it('meta → token(id 0..n-1) → done(id n) 순서이고 meta에는 id가 없다. 종료 이벤트 뒤 서버가 응답을 끝낸다', async () => {
    const h = await start();
    const id = open(h.buffer);
    h.buffer.append(id, '안');
    h.buffer.append(id, '녕');
    h.buffer.complete(id, { type: 'done', finishReason: 'length', usage: USAGE });

    const connection = await openSse(`${h.url}/stream/${id}`);
    await vi.waitFor(() => {
      expect(connection.ended()).toBe(true);
    });

    const frames = parseSseFrames(connection.text());
    expect(frames.map((frame) => [frame.id, frame.event])).toEqual([
      [undefined, 'meta'],
      ['0', 'token'],
      ['1', 'token'],
      ['2', 'done'],
    ]);
    expect(JSON.parse(frames[0]?.data ?? '')).toMatchObject({ generationId: id, modelProfileId: 'qwen3-8b' });
    expect(JSON.parse(frames[3]?.data ?? '')).toEqual({ finishReason: 'length', promptTokens: 5, completionTokens: 2 });
    expect(h.streams.openCount).toBe(0);
  });

  it('error 종료도 error 프레임 뒤에 응답을 끝낸다', async () => {
    const h = await start();
    const id = open(h.buffer);
    h.buffer.append(id, 'a');
    h.buffer.fail(id, { code: 'ollama_unavailable', message: '연결 실패' });

    const connection = await openSse(`${h.url}/stream/${id}`);
    await vi.waitFor(() => {
      expect(connection.ended()).toBe(true);
    });

    const frames = parseSseFrames(connection.text());
    expect(frames.map((frame) => frame.event)).toEqual(['meta', 'token', 'error']);
    expect(JSON.parse(frames[2]?.data ?? '')).toEqual({ code: 'ollama_unavailable', message: '연결 실패' });
  });

  it('진행 중인 생성: 재생 뒤 실시간 이벤트를 이어서 받는다 (첫 토큰 전에도 헤더와 meta를 받는다)', async () => {
    const h = await start();
    const id = open(h.buffer);

    const connection = await openSse(`${h.url}/stream/${id}`);
    await connection.waitFor((text) => text.includes('event: meta'));
    expect(parseSseFrames(connection.text()).map((frame) => frame.event)).toEqual(['meta']);
    h.buffer.append(id, 'a');
    await connection.waitFor((text) => text.includes('event: token'));
    h.buffer.append(id, 'b');
    h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });
    await connection.waitFor(finished);

    expect(parseSseFrames(connection.text()).map((frame) => frame.event)).toEqual(['meta', 'token', 'token', 'done']);
  });

  it('두 구독자가 같은 프레임을 받는다', async () => {
    const h = await start();
    const id = open(h.buffer);
    h.buffer.append(id, 'a');
    const first = await openSse(`${h.url}/stream/${id}`);
    const second = await openSse(`${h.url}/stream/${id}`);
    await Promise.all([first.waitFor((text) => text.includes('event: token')), second.waitFor((text) => text.includes('event: token'))]);
    h.buffer.append(id, 'b');
    h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: USAGE });
    await Promise.all([first.waitFor(finished), second.waitFor(finished)]);

    expect(second.text()).toBe(first.text());
    expect(h.streams.openCount).toBeLessThanOrEqual(2);
  });

  it('Last-Event-ID 헤더는 무시한다: 항상 offset 0부터 재생한다', async () => {
    const h = await start();
    const id = open(h.buffer);
    h.buffer.append(id, 'a');
    h.buffer.append(id, 'b');
    h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });

    const connection = await openSse(`${h.url}/stream/${id}`, { headers: { 'last-event-id': '1' } });
    await connection.waitFor(finished);

    expect(parseSseFrames(connection.text()).map((frame) => frame.id)).toEqual([undefined, '0', '1', '2']);
  });

  it('끝나면 구독을 해제한다 (다시 10개까지 구독할 수 있다)', async () => {
    const h = await start();
    const id = open(h.buffer);
    h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });
    const connection = await openSse(`${h.url}/stream/${id}`);
    await vi.waitFor(() => {
      expect(connection.ended()).toBe(true);
    });

    await vi.waitFor(() => {
      expect(h.streams.openCount).toBe(0);
    });
    for (let index = 0; index < GENERATION_MAX_SUBSCRIBERS; index += 1) {
      expect(h.buffer.subscribe(OWNER, id).ok).toBe(true);
    }
  });
});

describe('연결 종료와 서버 종료 (AC15)', () => {
  it('클라이언트가 끊으면 그 구독만 끝나고 해제된다. 생성(버퍼)은 계속 진행된다', async () => {
    const h = await start();
    const id = open(h.buffer);
    h.buffer.append(id, 'a');
    const connection = await openSse(`${h.url}/stream/${id}`);
    await connection.waitFor((text) => text.includes('event: token'));
    expect(h.streams.openCount).toBe(1);

    connection.close();
    await vi.waitFor(() => {
      expect(h.streams.openCount).toBe(0);
    });

    expect(h.buffer.append(id, 'b')).toEqual({ ok: true, value: 1 });
    expect(h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null }).ok).toBe(true);
    expect(h.warnings).toEqual([]);
  });

  it('두 구독자 중 하나가 끊어도 다른 쪽은 끝까지 받는다', async () => {
    const h = await start();
    const id = open(h.buffer);
    const first = await openSse(`${h.url}/stream/${id}`);
    const second = await openSse(`${h.url}/stream/${id}`);
    h.buffer.append(id, 'a');
    await Promise.all([first.waitFor((text) => text.includes('event: token')), second.waitFor((text) => text.includes('event: token'))]);

    first.close();
    await vi.waitFor(() => {
      expect(h.streams.openCount).toBe(1);
    });
    h.buffer.append(id, 'b');
    h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });
    await second.waitFor(finished);

    expect(parseSseFrames(second.text()).map((frame) => frame.event)).toEqual(['meta', 'token', 'token', 'done']);
  });

  it('closeAll: 열린 스트림을 모두 끝낸다 (app.close가 열린 연결 때문에 멈추지 않는다)', async () => {
    const h = await start();
    const id = open(h.buffer);
    const connection = await openSse(`${h.url}/stream/${id}`);
    await connection.waitFor((text) => text.includes('event: meta'));
    expect(h.streams.openCount).toBe(1);

    h.streams.closeAll();

    await vi.waitFor(() => {
      expect(connection.ended()).toBe(true);
    });
    await vi.waitFor(() => {
      expect(h.streams.openCount).toBe(0);
    });
  });
});

describe('하트비트 (setInterval만 fake timers, AC14)', () => {
  function pings(text: string): number {
    return text.split(SSE_HEARTBEAT_FRAME).length - 1;
  }

  it('SSE_HEARTBEAT_INTERVAL_MS마다 `: ping` 주석 프레임을 보낸다 (간격 전에는 보내지 않는다)', async () => {
    const h = await start(15_000);
    const id = open(h.buffer);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const connection = await openSse(`${h.url}/stream/${id}`);
    await connection.waitFor((text) => text.includes('event: meta'));

    vi.advanceTimersByTime(14_999);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(pings(connection.text())).toBe(0);

    vi.advanceTimersByTime(1);
    await connection.waitFor((text) => pings(text) === 1);
    vi.advanceTimersByTime(30_000);
    await connection.waitFor((text) => pings(text) === 3);

    // 하트비트는 이벤트가 아니라 주석이다
    expect(parseSseFrames(connection.text()).filter((frame) => frame.event !== undefined).map((frame) => frame.event)).toEqual(['meta']);
    vi.useRealTimers();
    h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });
    await connection.waitFor(finished);
  });

  it('스트림이 끝나면 하트비트를 멈춘다 (타이머 정리)', async () => {
    const h = await start(1000);
    const id = open(h.buffer);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const connection = await openSse(`${h.url}/stream/${id}`);
    await connection.waitFor((text) => text.includes('event: meta'));
    expect(vi.getTimerCount()).toBeGreaterThanOrEqual(1);
    const before = vi.getTimerCount();

    h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });
    await connection.waitFor(finished);
    await vi.waitFor(() => {
      expect(h.streams.openCount).toBe(0);
    });

    expect(vi.getTimerCount()).toBe(before - 1);
  });
});

describe('스트림 중 오류', () => {
  it('계약을 어기는 이벤트(서버 버그)는 JSON 오류로 바꾸지 못하므로 오류 이름만 경고 로그에 남기고 응답을 끝낸다 (내용 없음)', async () => {
    const h = await start();
    const id = open(h.buffer);
    h.buffer.append(id, 'example-sentinel-token-text');
    // completionTokens가 음수라 SSE 직렬화 전 검증에서 실패한다
    h.buffer.complete(id, { type: 'done', finishReason: 'stop', usage: { ...USAGE, completionTokens: -1 } });

    const connection = await openSse(`${h.url}/stream/${id}`);
    await vi.waitFor(() => {
      expect(connection.ended()).toBe(true);
    });

    expect(connection.status).toBe(200);
    expect(parseSseFrames(connection.text()).map((frame) => frame.event)).toEqual(['meta', 'token']);
    expect(h.warnings).toHaveLength(1);
    expect(h.warnings[0]).toMatchObject({ msg: 'generation stream failed', errName: 'ZodError', generationId: id });
    expect(JSON.stringify(h.warnings)).not.toContain('example-sentinel-token-text');
    await vi.waitFor(() => {
      expect(h.streams.openCount).toBe(0);
    });
  });
});
