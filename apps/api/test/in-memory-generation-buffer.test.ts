import { randomUUID } from 'node:crypto';

import type { BufferedEvent } from '@lcc/core';
import { GenerationIdSchema, ModelProfileIdSchema, UserIdSchema, newMessageId } from '@lcc/shared';
import type { GenerationId, GenerationMetaEvent, UserId } from '@lcc/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  GENERATION_BUFFER_RETENTION_MS,
  GENERATION_MAX_SUBSCRIBERS,
  InMemoryGenerationBuffer,
} from '../src/chat/in-memory-generation-buffer.js';

// 프로세스 메모리 생성 버퍼 (AC11, AC12, AC14, AC15): 열기/구독/소유자 범위, offset 부여, 재생 + 실시간, 종료 이벤트,
// 늦은 구독자, 두 구독자, 보관 시간 뒤 정리(fake timers), 구독자 상한과 해제, 구독자 연결 종료가 생성에 영향을 주지 않음

const OWNER = UserIdSchema.parse(randomUUID());
const OTHER_OWNER = UserIdSchema.parse(randomUUID());
const USAGE = { promptTokens: 12, promptCachedTokens: 0, completionTokens: 3, promptEvalMs: null, evalMs: null, totalMs: null };

function meta(generationId: GenerationId): GenerationMetaEvent {
  const assistant = newMessageId();
  return {
    generationId,
    userMessageId: newMessageId(),
    assistantMessageId: assistant,
    modelProfileId: ModelProfileIdSchema.parse('qwen3-8b'),
    context: { truncated: false, excludedCount: 0, firstIncludedMessageId: null },
  };
}

function newId(): GenerationId {
  return GenerationIdSchema.parse(randomUUID());
}

function opened(buffer: InMemoryGenerationBuffer, owner: UserId = OWNER): GenerationId {
  const id = newId();
  buffer.open(id, owner, meta(id));
  return id;
}

async function drain(buffer: InMemoryGenerationBuffer, id: GenerationId, fromOffset = 0, signal = new AbortController().signal): Promise<BufferedEvent[]> {
  const events: BufferedEvent[] = [];
  for await (const event of buffer.read(id, fromOffset, signal)) {
    events.push(event);
  }
  return events;
}

describe('상수', () => {
  it('보관 시간 60초, 동시 구독자 상한 10', () => {
    expect(GENERATION_BUFFER_RETENTION_MS).toBe(60_000);
    expect(GENERATION_MAX_SUBSCRIBERS).toBe(10);
  });
});

describe('open / lookup / subscribe', () => {
  it('열면 소유자가 같을 때만 메타데이터를 찾을 수 있다 (다른 소유자는 없는 것으로 본다)', () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = newId();
    const generationMeta = meta(id);
    buffer.open(id, OWNER, generationMeta);

    expect(buffer.lookup(OWNER, id)).toBe(generationMeta);
    expect(buffer.lookup(OTHER_OWNER, id)).toBeUndefined();
    expect(buffer.lookup(OWNER, newId())).toBeUndefined();
  });

  it('같은 ID를 두 번 열면 오류다 (generationId는 assistant 메시지 ID라 유일하다)', () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);

    expect(() => {
      buffer.open(id, OWNER, meta(id));
    }).toThrow('already exists');
  });

  it('subscribe: 없는 ID, 다른 소유자는 not_found다', () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);

    expect(buffer.subscribe(OWNER, newId())).toEqual({ ok: false, error: { kind: 'not_found' } });
    expect(buffer.subscribe(OTHER_OWNER, id)).toEqual({ ok: false, error: { kind: 'not_found' } });
  });

  it('subscribe: 메타데이터를 돌려준다', () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = newId();
    const generationMeta = meta(id);
    buffer.open(id, OWNER, generationMeta);

    const subscription = buffer.subscribe(OWNER, id);

    expect(subscription.ok && subscription.value.meta).toBe(generationMeta);
  });
});

describe('구독자 상한과 해제 (429)', () => {
  it('11번째 구독은 too_many_subscribers이고, 해제하면 다시 구독할 수 있다', () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    const subscriptions = Array.from({ length: GENERATION_MAX_SUBSCRIBERS }, () => buffer.subscribe(OWNER, id));

    expect(subscriptions.every((subscription) => subscription.ok)).toBe(true);
    expect(buffer.subscribe(OWNER, id)).toEqual({ ok: false, error: { kind: 'too_many_subscribers' } });

    const first = subscriptions[0];
    if (first?.ok !== true) {
      throw new Error('first subscription should be ok');
    }
    first.value.release();
    expect(buffer.subscribe(OWNER, id).ok).toBe(true);
  });

  it('release를 여러 번 호출해도 한 번만 반영된다', () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    const subscriptions = Array.from({ length: GENERATION_MAX_SUBSCRIBERS }, () => buffer.subscribe(OWNER, id));
    const first = subscriptions[0];
    if (first?.ok !== true) {
      throw new Error('first subscription should be ok');
    }

    first.value.release();
    first.value.release();
    first.value.release();

    expect(buffer.subscribe(OWNER, id).ok).toBe(true);
    // 두 번째 새 구독은 상한(10) 초과다: 3번 해제해도 자리는 하나만 비었다
    expect(buffer.subscribe(OWNER, id)).toEqual({ ok: false, error: { kind: 'too_many_subscribers' } });
  });

  it('상한은 생성마다 따로 센다', () => {
    const buffer = new InMemoryGenerationBuffer();
    const first = opened(buffer);
    const second = opened(buffer);
    for (let index = 0; index < GENERATION_MAX_SUBSCRIBERS; index += 1) {
      buffer.subscribe(OWNER, first);
    }

    expect(buffer.subscribe(OWNER, second).ok).toBe(true);
  });
});

describe('append / complete / fail', () => {
  it('append는 0부터 offset을 부여한다', () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);

    expect(buffer.append(id, 'a')).toEqual({ ok: true, value: 0 });
    expect(buffer.append(id, 'b')).toEqual({ ok: true, value: 1 });
    expect(buffer.append(id, 'c')).toEqual({ ok: true, value: 2 });
  });

  it('없는 ID는 unknown_generation 오류다', () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = newId();

    expect(buffer.append(id, 'a')).toMatchObject({ ok: false, error: { kind: 'unknown_generation' } });
    expect(buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null })).toMatchObject({ ok: false, error: { kind: 'unknown_generation' } });
    expect(buffer.fail(id, { code: 'internal', message: 'x' })).toMatchObject({ ok: false, error: { kind: 'unknown_generation' } });
  });

  it('종료 뒤에는 append/complete/fail 모두 already_finished다', () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    buffer.append(id, 'a');
    buffer.complete(id, { type: 'done', finishReason: 'stop', usage: USAGE });

    expect(buffer.append(id, 'late')).toMatchObject({ ok: false, error: { kind: 'already_finished' } });
    expect(buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null })).toMatchObject({ ok: false, error: { kind: 'already_finished' } });
    expect(buffer.fail(id, { code: 'internal', message: 'x' })).toMatchObject({ ok: false, error: { kind: 'already_finished' } });
  });

  it('종료 이벤트의 offset은 토큰 개수와 같다 (토큰 0..n-1, 종료 n)', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    buffer.append(id, 'a');
    buffer.append(id, 'b');
    buffer.complete(id, { type: 'done', finishReason: 'length', usage: USAGE });

    expect(await drain(buffer, id)).toEqual([
      { type: 'token', offset: 0, text: 'a' },
      { type: 'token', offset: 1, text: 'b' },
      { type: 'done', offset: 2, finishReason: 'length', usage: USAGE },
    ]);
  });

  it('fail은 error 이벤트로 기록된다 (코드와 메시지)', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    buffer.append(id, 'a');
    buffer.fail(id, { code: 'timeout', message: '응답 시간이 초과되었습니다.' });

    expect(await drain(buffer, id)).toEqual([
      { type: 'token', offset: 0, text: 'a' },
      { type: 'error', offset: 1, code: 'timeout', message: '응답 시간이 초과되었습니다.' },
    ]);
  });

  it('blocked 종료도 기록한다', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    buffer.complete(id, { type: 'blocked', reason: 'example-reason' });

    expect(await drain(buffer, id)).toEqual([{ type: 'blocked', offset: 0, reason: 'example-reason' }]);
  });
});

describe('read: 재생과 실시간 (AC11, AC14)', () => {
  it('늦은 구독자는 offset 0부터 쌓인 이벤트를 모두 받고 종료 이벤트에서 끝난다', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    buffer.append(id, 'a');
    buffer.append(id, 'b');
    buffer.complete(id, { type: 'done', finishReason: 'stop', usage: USAGE });

    const events = await drain(buffer, id);

    expect(events.map((event) => event.type)).toEqual(['token', 'token', 'done']);
  });

  it('fromOffset이 있으면 그 offset부터 읽는다 (음수는 0으로 본다)', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    buffer.append(id, 'a');
    buffer.append(id, 'b');
    buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });

    expect((await drain(buffer, id, 1)).map((event) => event.offset)).toEqual([1, 2]);
    expect((await drain(buffer, id, -5)).map((event) => event.offset)).toEqual([0, 1, 2]);
    expect(await drain(buffer, id, 99)).toEqual([]);
  });

  it('재생이 끝난 뒤 생성이 계속되면 실시간 이벤트를 이어서 받는다', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    buffer.append(id, 'a');
    const reading = drain(buffer, id);

    await Promise.resolve();
    buffer.append(id, 'b');
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    buffer.append(id, 'c');
    buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });

    expect((await reading).map((event) => event.type)).toEqual(['token', 'token', 'token', 'done']);
  });

  it('두 구독자가 같은 이벤트 순서를 받는다 (하나는 일찍, 하나는 중간에 합류)', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    const early = drain(buffer, id);
    buffer.append(id, 'a');
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    const late = drain(buffer, id);
    buffer.append(id, 'b');
    buffer.complete(id, { type: 'done', finishReason: 'stop', usage: USAGE });

    const [first, second] = await Promise.all([early, late]);

    expect(second).toEqual(first);
    expect(first).toHaveLength(3);
  });

  it('구독자의 abort는 그 읽기만 끝내고 생성(append/complete)에는 영향이 없다 (AC15)', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    const controller = new AbortController();
    const aborted = drain(buffer, id, 0, controller.signal);
    const survivor = drain(buffer, id);

    buffer.append(id, 'a');
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    controller.abort();
    const abortedEvents = await aborted;
    const appended = buffer.append(id, 'b');
    buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });

    expect(abortedEvents.map((event) => event.type)).toEqual(['token']);
    expect(appended).toEqual({ ok: true, value: 1 });
    expect((await survivor).map((event) => event.type)).toEqual(['token', 'token', 'done']);
  });

  it('이미 abort된 signal이면 이벤트가 있어도 아무것도 내보내지 않는다', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    buffer.append(id, 'a');
    const controller = new AbortController();
    controller.abort();

    expect(await drain(buffer, id, 0, controller.signal)).toEqual([]);
  });

  it('없는 ID를 읽으면 조용히 끝난다', async () => {
    expect(await drain(new InMemoryGenerationBuffer(), newId())).toEqual([]);
  });
});

describe('보관 시간 뒤 정리 (fake timers)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('종료 이벤트 뒤 retentionMs가 지나기 전에는 조회·구독·재생이 되고, 지나면 not_found다', async () => {
    const buffer = new InMemoryGenerationBuffer(60_000);
    const id = opened(buffer);
    buffer.append(id, 'a');
    buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });

    await vi.advanceTimersByTimeAsync(59_999);
    expect(buffer.lookup(OWNER, id)).toBeDefined();
    expect(buffer.subscribe(OWNER, id).ok).toBe(true);
    expect((await drain(buffer, id)).map((event) => event.type)).toEqual(['token', 'done']);

    await vi.advanceTimersByTimeAsync(1);

    expect(buffer.lookup(OWNER, id)).toBeUndefined();
    expect(buffer.subscribe(OWNER, id)).toEqual({ ok: false, error: { kind: 'not_found' } });
  });

  it('보관 시간은 종료 이벤트부터 센다 (생성 중에는 지워지지 않는다)', async () => {
    const buffer = new InMemoryGenerationBuffer(1000);
    const id = opened(buffer);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(buffer.lookup(OWNER, id)).toBeDefined();
    expect(buffer.append(id, 'a').ok).toBe(true);
  });

  it('error 종료도 같은 보관 시간 뒤 정리된다', async () => {
    const buffer = new InMemoryGenerationBuffer(1000);
    const id = opened(buffer);
    buffer.fail(id, { code: 'internal', message: 'x' });

    await vi.advanceTimersByTimeAsync(1000);

    expect(buffer.lookup(OWNER, id)).toBeUndefined();
  });

  it('정리 시 대기 중인 읽기는 깨어나 끝난다', async () => {
    const buffer = new InMemoryGenerationBuffer(1000);
    const id = opened(buffer);
    buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });
    const reading = drain(buffer, id, 1);

    await vi.advanceTimersByTimeAsync(1000);

    expect(await reading).toEqual([]);
  });
});

describe('보관 타이머 (실제 타이머)', () => {
  it('보관 타이머는 unref되어 프로세스 종료를 붙잡지 않는다', () => {
    const buffer = new InMemoryGenerationBuffer(60_000);
    const id = opened(buffer);
    // 호출을 그대로 통과시키면서 만들어진 타이머 핸들을 기록한다
    const spy = vi.spyOn(globalThis, 'setTimeout');
    try {
      buffer.complete(id, { type: 'done', finishReason: 'stop', usage: null });
      const created = spy.mock.results.flatMap((result) => (result.type === 'return' ? [result.value] : []));
      expect(created).toHaveLength(1);
      expect(created[0]?.hasRef()).toBe(false);
    } finally {
      spy.mockRestore();
    }
    buffer.onApplicationShutdown();
  });
});

describe('onApplicationShutdown', () => {
  it('항목을 모두 지우고 기다리는 읽기를 깨운다 (app.close가 열린 구독 때문에 멈추지 않는다)', async () => {
    const buffer = new InMemoryGenerationBuffer();
    const id = opened(buffer);
    const reading = drain(buffer, id);

    buffer.onApplicationShutdown();

    expect(await reading).toEqual([]);
    expect(buffer.lookup(OWNER, id)).toBeUndefined();
  });
});
