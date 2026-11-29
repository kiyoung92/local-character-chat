import { sql } from 'drizzle-orm';
import { bigint, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

import type { DeadLetterId, EventEnvelope, EventId } from '@lcc/shared';

import { createdAt, nullableTimestamp } from './_helpers.js';

// Transactional outbox. api가 도메인 쓰기와 같은 트랜잭션에서 INSERT하고 worker OutboxRelay가 발행한다.
export const outbox = pgTable(
  'outbox',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    topic: text('topic').notNull(),
    key: text('key').notNull(),
    envelope: jsonb('envelope').notNull().$type<EventEnvelope>(),
    createdAt: createdAt(),
    publishedAt: nullableTimestamp('published_at'),
  },
  (t) => [index('outbox_unpublished_idx').on(t.id).where(sql`${t.publishedAt} IS NULL`)],
);

// 소비자 멱등 처리 기록. 결과 저장과 같은 트랜잭션에서 INSERT한다.
export const processedEvents = pgTable(
  'processed_events',
  {
    consumer: text('consumer').notNull(),
    eventId: uuid('event_id').notNull().$type<EventId>(),
    processedAt: timestamp('processed_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'processed_events_pk', columns: [t.consumer, t.eventId] })],
);

// DLQ 토픽 소비 결과 보관 (재처리 UI용). envelope은 검증 실패한 원본일 수 있어 unknown으로 둔다.
export const deadLetters = pgTable(
  'dead_letters',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<DeadLetterId>(),
    topic: text('topic').notNull(),
    key: text('key').notNull(),
    envelope: jsonb('envelope').notNull().$type<unknown>(),
    error: text('error').notNull(),
    attempts: integer('attempts').notNull(),
    createdAt: createdAt(),
    replayedAt: nullableTimestamp('replayed_at'),
  },
  (t) => [index('dead_letters_topic_created_idx').on(t.topic, t.createdAt)],
);
