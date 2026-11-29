import { describe, expectTypeOf, it } from 'vitest';
import { z } from 'zod';

import type { EventEnvelope, EventId, TypedEventEnvelope } from '../src/index.js';
import { createEnvelope, defineEvent } from '../src/index.js';
import type { EventEnvelopeSchema } from '../src/index.js';

const messageCreated = defineEvent(
  'chat.message.created',
  1,
  z.object({ messageId: z.string(), count: z.number() }),
);

describe('이벤트 봉투 타입', () => {
  it('EventEnvelope는 스키마에서 유도되고 payload는 unknown이다', () => {
    expectTypeOf<EventEnvelope>().toEqualTypeOf<z.infer<typeof EventEnvelopeSchema>>();
    expectTypeOf<EventEnvelope['payload']>().toBeUnknown();
    expectTypeOf<EventEnvelope['event_id']>().toEqualTypeOf<EventId>();
    expectTypeOf<EventEnvelope['schema_version']>().toBeNumber();
    expectTypeOf<EventEnvelope['trace_id']>().toEqualTypeOf<string | undefined>();
  });

  it('defineEvent의 type 인자는 리터럴 타입으로 유지된다', () => {
    expectTypeOf(messageCreated.type).toEqualTypeOf<'chat.message.created'>();
  });

  it('createEnvelope의 반환 타입은 type과 payload가 구체화된 봉투다', () => {
    const envelope = createEnvelope(messageCreated, { key: 'k', payload: { messageId: 'm', count: 1 } });
    expectTypeOf(envelope).toEqualTypeOf<TypedEventEnvelope<'chat.message.created', { messageId: string; count: number }>>();
    expectTypeOf(envelope.type).toEqualTypeOf<'chat.message.created'>();
    expectTypeOf(envelope.payload).toEqualTypeOf<{ messageId: string; count: number }>();
  });

  it('정의 schema의 출력도 구체화된 봉투 타입이다', () => {
    type Output = z.output<typeof messageCreated.schema>;
    expectTypeOf<Output>().toEqualTypeOf<TypedEventEnvelope<'chat.message.created', { messageId: string; count: number }>>();
  });

  it('잘못된 payload 타입을 넘기면 컴파일 에러가 난다', () => {
    // @ts-expect-error count는 number여야 하므로 문자열은 허용되지 않는다
    createEnvelope(messageCreated, { key: 'k', payload: { messageId: 'm', count: 'one' } });
    // @ts-expect-error payload 필수 필드 messageId가 빠졌다
    createEnvelope(messageCreated, { key: 'k', payload: { count: 1 } });
  });
});
