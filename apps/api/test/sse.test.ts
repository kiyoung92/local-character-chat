import { randomUUID } from 'node:crypto';

import type { BufferedEvent } from '@lcc/core';
import {
  GenerationDoneEventSchema,
  GenerationErrorEventSchema,
  GenerationIdSchema,
  GenerationMetaEventSchema,
  GenerationTokenEventSchema,
  ModelProfileIdSchema,
  newMessageId,
} from '@lcc/shared';
import type { GenerationMetaEvent } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import {
  SSE_HEARTBEAT_FRAME,
  SSE_RESPONSE_HEADERS,
  formatBufferedEvent,
  formatMetaFrame,
  formatSseEvent,
  writeWithBackpressure,
} from '../src/chat/sse.js';
import type { SseWritable } from '../src/chat/sse.js';

// SSE 프레임 형식과 쓰기 (AC11, AC12, AC14): meta는 id 없음, 나머지는 id = offset, data는 한 줄 JSON, 헤더·하트비트, 배압

const USAGE = { promptTokens: 12, promptCachedTokens: 4, completionTokens: 3, promptEvalMs: null, evalMs: null, totalMs: null };

function meta(): GenerationMetaEvent {
  return {
    generationId: GenerationIdSchema.parse(randomUUID()),
    userMessageId: newMessageId(),
    assistantMessageId: newMessageId(),
    modelProfileId: ModelProfileIdSchema.parse('qwen3-8b'),
    context: { truncated: true, excludedCount: 2, firstIncludedMessageId: newMessageId() },
  };
}

// 프레임 하나를 { id, event, data }로 읽는다
function parseFrame(frame: string): { readonly id: string | undefined; readonly event: string | undefined; readonly data: string | undefined } {
  expect(frame.endsWith('\n\n')).toBe(true);
  const fields = new Map<string, string>();
  for (const line of frame.slice(0, -2).split('\n')) {
    const separator = line.indexOf(': ');
    fields.set(line.slice(0, separator), line.slice(separator + 2));
  }
  return { id: fields.get('id'), event: fields.get('event'), data: fields.get('data') };
}

describe('상수', () => {
  it('응답 헤더: event-stream, no-cache/no-transform, 프록시 버퍼링 방지, CORS 헤더 없음', () => {
    expect(SSE_RESPONSE_HEADERS).toEqual({
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    });
    expect(Object.keys(SSE_RESPONSE_HEADERS).some((name) => name.startsWith('access-control'))).toBe(false);
  });

  it('하트비트는 SSE 주석 프레임이다', () => {
    expect(SSE_HEARTBEAT_FRAME).toBe(': ping\n\n');
  });
});

describe('formatSseEvent', () => {
  it('id가 있으면 id 줄이 맨 앞이고 event, data 순서다', () => {
    expect(formatSseEvent('token', { text: 'a' }, 3)).toBe('id: 3\nevent: token\ndata: {"text":"a"}\n\n');
  });

  it('id가 없으면 id 줄이 없다 (meta)', () => {
    expect(formatSseEvent('meta', { a: 1 })).toBe('event: meta\ndata: {"a":1}\n\n');
  });

  it('offset 0도 id 줄로 내보낸다', () => {
    expect(formatSseEvent('token', { text: 'a' }, 0).startsWith('id: 0\n')).toBe(true);
  });

  it('개행·따옴표·CR·유니코드 줄 구분자가 있는 본문도 data는 항상 한 줄이다 (프레임 주입 방지)', () => {
    const hostile = 'a\nb\r\nevent: error\ndata: x\n\n  "q"';

    const frame = formatSseEvent('token', { text: hostile }, 1);

    // 프레임은 정확히 한 번의 빈 줄(끝)로만 끝난다
    expect(frame.indexOf('\n\n')).toBe(frame.length - 2);
    const parsed = parseFrame(frame);
    expect(parsed.event).toBe('token');
    expect(GenerationTokenEventSchema.parse(JSON.parse(parsed.data ?? '')).text).toBe(hostile);
    expect(frame.split('\n')).toHaveLength(5);
  });
});

describe('formatMetaFrame', () => {
  it('meta 이벤트는 id 없이 모든 필드를 담는다 (AC11)', () => {
    const value = meta();

    const parsed = parseFrame(formatMetaFrame(value));

    expect(parsed.id).toBeUndefined();
    expect(parsed.event).toBe('meta');
    expect(GenerationMetaEventSchema.parse(JSON.parse(parsed.data ?? ''))).toEqual(value);
  });

  it('계약을 어기는 메타데이터는 서버 버그이므로 던진다', () => {
    expect(() => formatMetaFrame({ ...meta(), modelProfileId: ModelProfileIdSchema.parse('qwen3-8b'), context: { truncated: true, excludedCount: -1, firstIncludedMessageId: null } })).toThrow();
  });
});

describe('formatBufferedEvent', () => {
  it('token: id = offset, data = { text }', () => {
    const parsed = parseFrame(formatBufferedEvent({ type: 'token', offset: 4, text: '안녕' }));

    expect(parsed).toMatchObject({ id: '4', event: 'token' });
    expect(JSON.parse(parsed.data ?? '')).toEqual({ text: '안녕' });
  });

  it('done: finishReason, promptTokens, completionTokens', () => {
    const parsed = parseFrame(formatBufferedEvent({ type: 'done', offset: 7, finishReason: 'length', usage: USAGE }));

    expect(parsed).toMatchObject({ id: '7', event: 'done' });
    expect(GenerationDoneEventSchema.parse(JSON.parse(parsed.data ?? ''))).toEqual({ finishReason: 'length', promptTokens: 12, completionTokens: 3 });
  });

  it('done: usage가 없으면 promptTokens null, completionTokens 0', () => {
    const parsed = parseFrame(formatBufferedEvent({ type: 'done', offset: 0, finishReason: 'stop', usage: null }));

    expect(JSON.parse(parsed.data ?? '')).toEqual({ finishReason: 'stop', promptTokens: null, completionTokens: 0 });
  });

  it('done: promptTokens가 null인 usage도 null로 내보낸다', () => {
    const parsed = parseFrame(formatBufferedEvent({ type: 'done', offset: 2, finishReason: 'stop', usage: { ...USAGE, promptTokens: null } }));

    expect(JSON.parse(parsed.data ?? '')).toMatchObject({ promptTokens: null, completionTokens: 3 });
  });

  it('error: 알려진 코드는 그대로, 알 수 없는 코드는 internal로 내보낸다', () => {
    const known = parseFrame(formatBufferedEvent({ type: 'error', offset: 3, code: 'timeout', message: '응답 시간이 초과되었습니다.' }));
    const unknown = parseFrame(formatBufferedEvent({ type: 'error', offset: 3, code: 'some_new_code', message: 'x' }));

    expect(known).toMatchObject({ id: '3', event: 'error' });
    expect(GenerationErrorEventSchema.parse(JSON.parse(known.data ?? ''))).toEqual({ code: 'timeout', message: '응답 시간이 초과되었습니다.' });
    expect(GenerationErrorEventSchema.parse(JSON.parse(unknown.data ?? ''))).toEqual({ code: 'internal', message: 'x' });
  });

  it('blocked: reason을 담는다', () => {
    const parsed = parseFrame(formatBufferedEvent({ type: 'blocked', offset: 5, reason: 'example-reason' }));

    expect(parsed).toMatchObject({ id: '5', event: 'blocked' });
    expect(JSON.parse(parsed.data ?? '')).toEqual({ reason: 'example-reason' });
  });

  it('음수 offset 등 계약을 어기는 이벤트는 던진다', () => {
    const bad: BufferedEvent = { type: 'done', offset: 0, finishReason: 'stop', usage: { ...USAGE, completionTokens: -1 } };

    expect(() => formatBufferedEvent(bad)).toThrow();
  });
});

describe('writeWithBackpressure', () => {
  interface FakeTarget extends SseWritable {
    readonly written: string[];
    listeners: Map<string, (() => void)[]>;
    emit(event: 'drain' | 'close'): void;
  }

  function fakeTarget(options: { readonly full?: boolean; readonly ended?: boolean; readonly destroyed?: boolean } = {}): FakeTarget {
    const listeners = new Map<string, (() => void)[]>();
    const written: string[] = [];
    const target: FakeTarget = {
      written,
      listeners,
      writableEnded: options.ended ?? false,
      destroyed: options.destroyed ?? false,
      write(chunk: string): boolean {
        written.push(chunk);
        return options.full !== true;
      },
      once(event, listener) {
        listeners.set(event, [...(listeners.get(event) ?? []), listener]);
        return target;
      },
      removeListener(event, listener) {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((candidate) => candidate !== listener),
        );
        return target;
      },
      emit(event) {
        for (const listener of listeners.get(event) ?? []) {
          listener();
        }
      },
    };
    return target;
  }

  it('버퍼에 여유가 있으면 바로 쓰고 끝난다', async () => {
    const target = fakeTarget();

    await writeWithBackpressure(target, 'frame');

    expect(target.written).toEqual(['frame']);
  });

  it('write가 false면 drain 때까지 기다리고, drain 뒤 리스너를 모두 정리한다', async () => {
    const target = fakeTarget({ full: true });
    let resolved = false;
    const pending = writeWithBackpressure(target, 'frame').then(() => {
      resolved = true;
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(resolved).toBe(false);
    target.emit('drain');
    await pending;

    expect(resolved).toBe(true);
    expect(target.written).toEqual(['frame']);
    expect(target.listeners.get('drain')).toEqual([]);
    expect(target.listeners.get('close')).toEqual([]);
  });

  it('write가 false인 동안 연결이 닫히면(close) 기다림을 끝낸다 (영원히 멈추지 않는다)', async () => {
    const target = fakeTarget({ full: true });
    const pending = writeWithBackpressure(target, 'frame');

    target.emit('close');

    await expect(pending).resolves.toBeUndefined();
    expect(target.listeners.get('drain')).toEqual([]);
  });

  it('이미 끝났거나(writableEnded) 파괴된(destroyed) 대상에는 쓰지 않는다', async () => {
    const ended = fakeTarget({ ended: true });
    const destroyed = fakeTarget({ destroyed: true });

    await writeWithBackpressure(ended, 'frame');
    await writeWithBackpressure(destroyed, 'frame');

    expect(ended.written).toEqual([]);
    expect(destroyed.written).toEqual([]);
  });
});
