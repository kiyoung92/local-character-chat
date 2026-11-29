import { v4 as uuidv4, v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { EVENT_TYPE_PATTERN, EventEnvelopeSchema, EventIdSchema, createEnvelope, defineEvent } from '../src/index.js';

// 지정한 키를 뺀 새 객체를 돌려준다
function omit(source: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(source).filter(([name]) => name !== key));
}

function validEnvelope(): Record<string, unknown> {
  return {
    event_id: uuidv7(),
    type: 'chat.message.created',
    schema_version: 1,
    occurred_at: '2026-11-29T12:00:00.000Z',
    key: 'session-1',
    payload: { anything: true },
  };
}

describe('EventEnvelopeSchema', () => {
  it('올바른 봉투를 받아들이고 payload는 unknown으로 둔다', () => {
    const parsed = EventEnvelopeSchema.parse(validEnvelope());
    expect(parsed.type).toBe('chat.message.created');
    expect(parsed.payload).toEqual({ anything: true });
  });

  it('trace_id는 선택이며 있으면 비어 있을 수 없다', () => {
    expect(EventEnvelopeSchema.safeParse({ ...validEnvelope(), trace_id: 'abc' }).success).toBe(true);
    expect(EventEnvelopeSchema.safeParse({ ...validEnvelope(), trace_id: '' }).success).toBe(false);
  });

  it('UUIDv7이 아닌 event_id를 거부한다', () => {
    const result = EventEnvelopeSchema.safeParse({ ...validEnvelope(), event_id: uuidv4() });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['event_id']);
  });

  it('type 형식 위반을 거부한다 (대문자, 단일 세그먼트, 숫자 시작, 빈 값)', () => {
    for (const type of ['Chat.message', 'chat', 'chat..message', '1chat.message', '', 'chat.message-created']) {
      expect(EventEnvelopeSchema.safeParse({ ...validEnvelope(), type }).success, type).toBe(false);
    }
    for (const type of ['chat.message', 'image.generation.started', 'llm_call.recorded']) {
      expect(EVENT_TYPE_PATTERN.test(type), type).toBe(true);
    }
  });

  it('schema_version은 양의 정수여야 한다', () => {
    for (const schema_version of [0, -1, 1.5, '1', null]) {
      expect(EventEnvelopeSchema.safeParse({ ...validEnvelope(), schema_version }).success, String(schema_version)).toBe(
        false,
      );
    }
  });

  it('occurred_at은 오프셋이 있는 ISO 8601이어야 한다', () => {
    expect(EventEnvelopeSchema.safeParse({ ...validEnvelope(), occurred_at: '2026-11-29T12:00:00+09:00' }).success).toBe(true);
    for (const occurred_at of ['2026-11-29', 'yesterday', '2026-11-29 12:00:00', '']) {
      expect(EventEnvelopeSchema.safeParse({ ...validEnvelope(), occurred_at }).success, occurred_at).toBe(false);
    }
  });

  it('key는 비어 있을 수 없다', () => {
    expect(EventEnvelopeSchema.safeParse({ ...validEnvelope(), key: '' }).success).toBe(false);
  });

  it('알 수 없는 키를 거부한다 (strict)', () => {
    expect(EventEnvelopeSchema.safeParse({ ...validEnvelope(), extra: 1 }).success).toBe(false);
  });

  it('필수 필드가 빠지면 거부한다', () => {
    for (const field of ['event_id', 'type', 'schema_version', 'occurred_at', 'key']) {
      expect(EventEnvelopeSchema.safeParse(omit(validEnvelope(), field)).success, field).toBe(false);
    }
  });
});

const messageCreated = defineEvent(
  'chat.message.created',
  1,
  z.object({ messageId: z.string().min(1), count: z.number().int() }),
);

describe('defineEvent', () => {
  it('잘못된 type 또는 schema_version으로는 정의할 수 없다', () => {
    const payload = z.object({});
    expect(() => defineEvent('Chat', 1, payload)).toThrow('Invalid event type');
    expect(() => defineEvent('chat.message', 0, payload)).toThrow('Invalid schema version');
    expect(() => defineEvent('chat.message', 1.5, payload)).toThrow('Invalid schema version');
  });

  it('payload를 2차 검증하고 파싱된 값을 돌려준다', () => {
    const parsed = messageCreated.schema.parse({ ...validEnvelope(), payload: { messageId: 'm1', count: 2 } });
    expect(parsed.type).toBe('chat.message.created');
    expect(parsed.payload).toEqual({ messageId: 'm1', count: 2 });
  });

  it('payload 오류의 경로가 payload 아래로 보고된다', () => {
    const result = messageCreated.schema.safeParse({ ...validEnvelope(), payload: { messageId: '', count: 1.5 } });
    expect(result.success).toBe(false);
    const paths = result.error?.issues.map((issue) => issue.path.join('.')).sort();
    expect(paths).toEqual(['payload.count', 'payload.messageId']);
  });

  it('type 또는 schema_version이 정의와 다르면 거부한다', () => {
    const payload = { messageId: 'm1', count: 1 };
    expect(messageCreated.schema.safeParse({ ...validEnvelope(), type: 'chat.message.deleted', payload }).success).toBe(false);
    expect(messageCreated.schema.safeParse({ ...validEnvelope(), schema_version: 2, payload }).success).toBe(false);
  });

  it('봉투 구조 오류도 그대로 거부한다', () => {
    const payload = { messageId: 'm1', count: 1 };
    expect(messageCreated.schema.safeParse({ ...validEnvelope(), event_id: uuidv4(), payload }).success).toBe(false);
  });
});

describe('createEnvelope', () => {
  it('UUIDv7 event_id와 고정된 시각으로 봉투 구조를 만족하는 값을 만든다', () => {
    const now = new Date('2026-11-29T12:34:56.789Z');
    const envelope = createEnvelope(messageCreated, { key: 'session-1', payload: { messageId: 'm1', count: 3 }, now });

    expect(EventEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(EventIdSchema.safeParse(envelope.event_id).success).toBe(true);
    expect(envelope).toMatchObject({
      type: 'chat.message.created',
      schema_version: 1,
      occurred_at: '2026-11-29T12:34:56.789Z',
      key: 'session-1',
      payload: { messageId: 'm1', count: 3 },
    });
  });

  it('traceId가 없으면 trace_id 키 자체를 만들지 않는다', () => {
    const envelope = createEnvelope(messageCreated, { key: 'k', payload: { messageId: 'm1', count: 1 } });
    expect('trace_id' in envelope).toBe(false);
  });

  it('traceId가 있으면 trace_id로 담는다', () => {
    const envelope = createEnvelope(messageCreated, {
      key: 'k',
      payload: { messageId: 'm1', count: 1 },
      traceId: 'trace-1',
    });
    expect(envelope.trace_id).toBe('trace-1');
  });

  it('now를 생략하면 현재 시각을 쓴다', () => {
    const before = Date.now();
    const envelope = createEnvelope(messageCreated, { key: 'k', payload: { messageId: 'm1', count: 1 } });
    const occurred = Date.parse(envelope.occurred_at);
    expect(occurred).toBeGreaterThanOrEqual(before);
    expect(occurred).toBeLessThanOrEqual(Date.now());
  });

  it('호출마다 서로 다른 event_id를 발급한다', () => {
    const first = createEnvelope(messageCreated, { key: 'k', payload: { messageId: 'm1', count: 1 } });
    const second = createEnvelope(messageCreated, { key: 'k', payload: { messageId: 'm1', count: 1 } });
    expect(first.event_id).not.toBe(second.event_id);
  });

  it('만든 봉투는 정의의 schema로 다시 파싱된다 (왕복)', () => {
    const envelope = createEnvelope(messageCreated, { key: 'k', payload: { messageId: 'm1', count: 1 } });
    expect(messageCreated.schema.parse(envelope)).toEqual(envelope);
  });

  it('잘못된 payload는 ZodError를 던진다', () => {
    expect(() => createEnvelope(messageCreated, { key: 'k', payload: { messageId: '', count: 1 } })).toThrow(z.ZodError);
  });

  it('빈 key는 ZodError를 던진다', () => {
    expect(() => createEnvelope(messageCreated, { key: '', payload: { messageId: 'm1', count: 1 } })).toThrow(z.ZodError);
  });
});
