import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, primaryKey, smallint, text, unique, uuid } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { FINISH_REASONS, GENERATION_ERROR_CODES, MESSAGE_ROLES, MESSAGE_STATUSES, newMessageId, RERANK_MODES } from '@lcc/shared';
import type {
  CharacterId,
  CharacterVersionId,
  FinishReason,
  GenerationErrorCode,
  MessageId,
  MessageRole,
  MessageStatus,
  ModelProfileId,
  PersonaId,
  RerankMode,
  SessionId,
  UserId,
} from '@lcc/shared';

import { createdAt, enumCheck, nullableTimestamp, sha256Check } from './_helpers.js';
import { characters, characterVersions } from './characters.js';
import { personas, users } from './users.js';

// 채팅 세션. 메시지는 parent_id 트리(분기)이고 active_leaf_id가 현재 보이는 경로의 끝을 가리킨다.
export const chatSessions = pgTable(
  'chat_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<SessionId>(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' })
      .$type<UserId>(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' })
      .$type<CharacterId>(),
    // 세션 생성 시점의 캐릭터 버전에 고정한다
    characterVersionId: uuid('character_version_id')
      .notNull()
      .references(() => characterVersions.id, { onDelete: 'cascade' })
      .$type<CharacterVersionId>(),
    personaId: uuid('persona_id')
      .references(() => personas.id, { onDelete: 'set null' })
      .$type<PersonaId>(),
    // config/models.yaml 프로필 ID (DB FK 아님)
    modelProfileId: text('model_profile_id').notNull().$type<ModelProfileId>(),
    rerankMode: text('rerank_mode').notNull().default('inherit').$type<RerankMode>(),
    // 순환 FK (chat_sessions <-> messages). active_leaf_id/summary_watermark_id가 같은 세션의 메시지를 가리키는지는
    // DB가 강제하지 않는다 (단일 컬럼 FK). 세션 일치 검증은 애플리케이션(메시지 저장소)이 책임진다.
    activeLeafId: uuid('active_leaf_id')
      .references((): AnyPgColumn => messages.id, { onDelete: 'set null' })
      .$type<MessageId>(),
    summaryWatermarkId: uuid('summary_watermark_id')
      .references((): AnyPgColumn => messages.id, { onDelete: 'set null' })
      .$type<MessageId>(),
    title: text('title').notNull().default(''),
    greetingIndex: integer('greeting_index').notNull().default(0),
    lastActiveAt: nullableTimestamp('last_active_at').notNull().defaultNow(),
    createdAt: createdAt(),
    deletedAt: nullableTimestamp('deleted_at'),
  },
  (t) => [
    enumCheck('chat_sessions_rerank_mode_check', t.rerankMode, RERANK_MODES),
    index('chat_sessions_owner_last_active_idx')
      .on(t.ownerId, t.lastActiveAt.desc())
      .where(sql`${t.deletedAt} IS NULL`),
    index('chat_sessions_character_id_idx').on(t.characterId),
    // FK 참조 측 인덱스: 참조 대상 행 삭제 시 RI 검사/cascade가 순차 스캔하지 않게 한다
    index('chat_sessions_character_version_id_idx').on(t.characterVersionId),
    index('chat_sessions_persona_id_idx').on(t.personaId),
    index('chat_sessions_active_leaf_id_idx').on(t.activeLeafId),
    index('chat_sessions_summary_watermark_id_idx').on(t.summaryWatermarkId),
  ],
);

// 메시지. id는 애플리케이션이 발급하는 UUIDv7이라 (session_id, id) 순서가 시간 순서다.
export const messages = pgTable(
  'messages',
  {
    id: uuid('id')
      .primaryKey()
      .$type<MessageId>()
      .$defaultFn(() => newMessageId()),
    sessionId: uuid('session_id')
      .notNull()
      .references((): AnyPgColumn => chatSessions.id, { onDelete: 'cascade' })
      .$type<SessionId>(),
    // 부모 FK는 아래 복합 FK (session_id, parent_id) -> (session_id, id)로 건다 (다른 세션 메시지를 부모로 둘 수 없다)
    parentId: uuid('parent_id').$type<MessageId>(),
    role: text('role').notNull().$type<MessageRole>(),
    content: text('content').notNull().default(''),
    status: text('status').notNull().$type<MessageStatus>(),
    modelProfileId: text('model_profile_id').$type<ModelProfileId>(),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
    finishReason: text('finish_reason').$type<FinishReason>(),
    // 실패(failed) 메시지의 실패 코드 (GENERATION_ERROR_CODES). 다른 상태에서는 NULL
    errorCode: text('error_code').$type<GenerationErrorCode>(),
    // -1(싫어요) | 1(좋아요) | NULL
    feedback: smallint('feedback'),
    createdAt: createdAt(),
    editedAt: nullableTimestamp('edited_at'),
  },
  (t) => [
    enumCheck('messages_role_check', t.role, MESSAGE_ROLES),
    enumCheck('messages_status_check', t.status, MESSAGE_STATUSES),
    check('messages_feedback_check', sql`${t.feedback} IN (-1, 1)`),
    // 복합 부모 FK의 참조 대상. 테이블 정의 안의 UNIQUE 제약이라 FK보다 먼저 만들어진다.
    unique('messages_session_id_id_uq').on(t.sessionId, t.id),
    // MATCH SIMPLE: parent_id가 NULL인 루트 메시지는 검사하지 않는다
    foreignKey({
      name: 'messages_session_parent_fk',
      columns: [t.sessionId, t.parentId],
      foreignColumns: [t.sessionId, t.id],
    }).onDelete('cascade'),
    index('messages_parent_id_idx').on(t.parentId),
    // 종료 사유는 완료(complete) 응답에만 있다 (읽는 쪽이 zod로 엄격하게 검증하므로 DB도 같은 값만 허용한다)
    enumCheck('messages_finish_reason_check', t.finishReason, FINISH_REASONS),
    check('messages_finish_reason_status_check', sql`${t.finishReason} IS NULL OR ${t.status} = 'complete'`),
    enumCheck('messages_error_code_check', t.errorCode, GENERATION_ERROR_CODES),
    check('messages_error_code_status_check', sql`${t.errorCode} IS NULL OR ${t.status} = 'failed'`),
    // 부팅 정리(남은 streaming 행 → failed)용 부분 인덱스
    index('messages_streaming_idx')
      .on(t.id)
      .where(sql`${t.status} = 'streaming'`),
  ],
);

// 메시지 전송 멱등 키 (POST /api/sessions/:id/messages의 Idempotency-Key). owner 단위로 유일하다.
// 같은 키 + 같은 대화 + 같은 요청 해시면 저장된 ID로 200 재응답, 그 외에는 422.
// 메시지 FK는 두지 않는다: 같은 트랜잭션에서 메시지보다 먼저 넣고(키 선점), ID는 생성 시점에 함께 정해진다.
// TTL 정리는 아직 없다 (대화/사용자 물리 삭제 시 cascade).
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' })
      .$type<UserId>(),
    key: text('key').notNull(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => chatSessions.id, { onDelete: 'cascade' })
      .$type<SessionId>(),
    // sha256(요청 지문) 소문자 hex
    requestHash: text('request_hash').notNull(),
    userMessageId: uuid('user_message_id').notNull().$type<MessageId>(),
    assistantMessageId: uuid('assistant_message_id').notNull().$type<MessageId>(),
    createdAt: createdAt(),
  },
  (t) => [
    // (owner_id, key) 유일성. 앞 열 owner_id가 users FK cascade 검사도 덮는다
    primaryKey({ name: 'idempotency_keys_pk', columns: [t.ownerId, t.key] }),
    check('idempotency_keys_key_check', sql`char_length(${t.key}) BETWEEN 8 AND 128`),
    sha256Check('idempotency_keys_request_hash_check', t.requestHash),
    index('idempotency_keys_session_id_idx').on(t.sessionId),
  ],
);
