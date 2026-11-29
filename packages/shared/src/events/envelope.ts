import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';

import { EventIdSchema } from '../ids.js';

// Kafka/outbox 이벤트 봉투. 1차로 봉투 구조를 검증하고, payload는 type별 스키마로 2차 검증한다.

// 예: chat.message.created (점으로 구분된 소문자 세그먼트 2개 이상)
export const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

export const EventEnvelopeSchema = z.strictObject({
  event_id: EventIdSchema,
  type: z.string().regex(EVENT_TYPE_PATTERN),
  schema_version: z.int().positive(),
  occurred_at: z.iso.datetime({ offset: true }),
  key: z.string().min(1),
  trace_id: z.string().min(1).optional(),
  payload: z.unknown(),
});

export type EventEnvelope = z.infer<typeof EventEnvelopeSchema>;

// type/payload가 구체화된 봉투 타입
export type TypedEventEnvelope<TType extends string, TPayload> = Omit<EventEnvelope, 'type' | 'payload'> & {
  readonly type: TType;
  readonly payload: TPayload;
};

// 이벤트 정의: type과 schema_version이 고정되고 payload가 2차 검증되는 봉투 스키마를 가진다
export function defineEvent<const TType extends string, TPayload extends z.ZodType>(
  type: TType,
  schemaVersion: number,
  payloadSchema: TPayload,
) {
  if (!EVENT_TYPE_PATTERN.test(type)) {
    throw new Error(`Invalid event type: ${type}`);
  }
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
    throw new Error(`Invalid schema version for ${type}: ${String(schemaVersion)}`);
  }

  // 1차: 봉투 구조 + type/schema_version 고정, 2차: payload를 type별 스키마로 검증
  const schema = EventEnvelopeSchema.extend({
    type: z.literal(type),
    schema_version: z.literal(schemaVersion),
  }).transform((envelope, ctx): TypedEventEnvelope<TType, z.output<TPayload>> => {
    const parsed = payloadSchema.safeParse(envelope.payload);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.issues.push({
          code: 'custom',
          message: issue.message,
          path: ['payload', ...issue.path],
          input: envelope.payload,
        });
      }
      return z.NEVER;
    }
    return { ...envelope, type, payload: parsed.data };
  });

  return { type, schemaVersion, payloadSchema, schema } as const;
}

// defineEvent가 반환하는 정의의 구조적 타입 (createEnvelope 입력용)
export interface EventDefinition<TType extends string, TPayload extends z.ZodType> {
  readonly type: TType;
  readonly schemaVersion: number;
  readonly payloadSchema: TPayload;
}

export interface CreateEnvelopeInput<TPayloadInput> {
  readonly key: string;
  readonly payload: TPayloadInput;
  readonly traceId?: string;
  // 테스트에서 시각을 고정하기 위한 주입점 (기본값: 현재 시각)
  readonly now?: Date;
}

// UUIDv7 event_id와 발생 시각을 채워 봉투를 만든다. 잘못된 입력은 프로그래밍 오류이므로 ZodError를 던진다.
export function createEnvelope<TType extends string, TPayload extends z.ZodType>(
  definition: EventDefinition<TType, TPayload>,
  input: CreateEnvelopeInput<z.input<TPayload>>,
): TypedEventEnvelope<TType, z.output<TPayload>> {
  const payload = definition.payloadSchema.parse(input.payload);
  const base = EventEnvelopeSchema.parse({
    event_id: uuidv7(),
    type: definition.type,
    schema_version: definition.schemaVersion,
    occurred_at: (input.now ?? new Date()).toISOString(),
    key: input.key,
    ...(input.traceId === undefined ? {} : { trace_id: input.traceId }),
    payload,
  });
  return { ...base, type: definition.type, payload };
}
