import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, smallint, text, unique, uuid } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import type { ChunkId, FactId, MessageId, NoteId, SessionId, SummaryId } from '@lcc/shared';

import {
  createdAt,
  EMPTY_UUID_ARRAY,
  nullableTimestamp,
  sha256Check,
  updatedAt,
  vector1024,
} from './_helpers.js';
import { chatSessions } from './chat.js';

// 메시지 범위 참조(start_msg_id, end_msg_id, branch_leaf_id, source_msg_ids)는 FK가 아니다.
// 파생 데이터이며 세션 cascade 또는 Purger가 정리한다.

// 계층 요약 (level 0 = 원문 구간 요약, 상위 level = 요약의 요약)
export const sessionSummaries = pgTable(
  'session_summaries',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<SummaryId>(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' })
      .$type<SessionId>(),
    level: smallint('level').notNull(),
    startMsgId: uuid('start_msg_id').notNull().$type<MessageId>(),
    endMsgId: uuid('end_msg_id').notNull().$type<MessageId>(),
    content: text('content').notNull(),
    tokenCount: integer('token_count').notNull(),
    branchLeafId: uuid('branch_leaf_id').$type<MessageId>(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('session_summaries_range_uq').on(t.sessionId, t.level, t.startMsgId, t.endMsgId),
    check('session_summaries_level_check', sql`${t.level} >= 0`),
  ],
);

// 추출된 사실 (subject-predicate-object). 정정되면 superseded_by로 새 사실을 가리킨다.
export const memoryFacts = pgTable(
  'memory_facts',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<FactId>(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' })
      .$type<SessionId>(),
    subject: text('subject').notNull(),
    predicate: text('predicate').notNull(),
    object: text('object').notNull(),
    importance: smallint('importance').notNull(),
    sourceMsgIds: uuid('source_msg_ids').array().notNull().default(EMPTY_UUID_ARRAY).$type<readonly MessageId[]>(),
    supersededBy: uuid('superseded_by')
      .references((): AnyPgColumn => memoryFacts.id, { onDelete: 'set null' })
      .$type<FactId>(),
    branchLeafId: uuid('branch_leaf_id').$type<MessageId>(),
    createdAt: createdAt(),
  },
  (t) => [
    check('memory_facts_importance_check', sql`${t.importance} BETWEEN 1 AND 10`),
    // 부분 인덱스는 세션 삭제 cascade(RI 검사)에 쓰이지 않으므로 전체 인덱스로 둔다
    index('memory_facts_session_id_idx').on(t.sessionId),
    index('memory_facts_superseded_by_idx').on(t.supersededBy),
  ],
);

// 사용자가 고정한 메모 (항상 프롬프트에 주입)
export const pinnedNotes = pgTable(
  'pinned_notes',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<NoteId>(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' })
      .$type<SessionId>(),
    content: text('content').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('pinned_notes_session_sort_idx').on(t.sessionId, t.sortOrder)],
);

// 장기 기억 청크. id = hash(session_id, start_msg, end_msg, embed_model_version) 이므로 재처리해도 멱등이다.
export const memoryChunks = pgTable(
  'memory_chunks',
  {
    id: text('id').primaryKey().$type<ChunkId>(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' })
      .$type<SessionId>(),
    startMsgId: uuid('start_msg_id').notNull().$type<MessageId>(),
    endMsgId: uuid('end_msg_id').notNull().$type<MessageId>(),
    text: text('text').notNull(),
    embedding: vector1024('embedding'),
    embedModel: text('embed_model').notNull(),
    branchLeafId: uuid('branch_leaf_id').$type<MessageId>(),
    // 분기 전환/메시지 수정으로 무효화된 시각 (검색 대상에서 제외)
    invalidatedAt: nullableTimestamp('invalidated_at'),
    createdAt: createdAt(),
  },
  (t) => [
    sha256Check('memory_chunks_id_check', t.id),
    index('memory_chunks_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
    index('memory_chunks_text_trgm_idx').using('gin', t.text.op('gin_trgm_ops')),
    // 검색용 부분 인덱스(§11)와 별도로, 세션 삭제 cascade(RI 검사)용 전체 인덱스를 둔다
    index('memory_chunks_session_active_idx')
      .on(t.sessionId)
      .where(sql`${t.invalidatedAt} IS NULL`),
    index('memory_chunks_session_id_idx').on(t.sessionId),
  ],
);
