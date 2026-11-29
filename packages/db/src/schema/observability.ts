import { boolean, index, integer, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';

import { LLM_CALL_PURPOSES } from '@lcc/shared';
import type { LlmCallId, LlmCallPurpose, MessageId, ModelProfileId, SessionId } from '@lcc/shared';

import { createdAt, enumCheck } from './_helpers.js';
import { chatSessions } from './chat.js';

// LLM 호출 추적 (trace-writer가 llm.call.v1 이벤트로 비동기 기록).
// message_id는 FK가 아니다: 추적 기록이 메시지 커밋보다 먼저 도착할 수 있다.
export const llmCalls = pgTable(
  'llm_calls',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<LlmCallId>(),
    sessionId: uuid('session_id')
      .references(() => chatSessions.id, { onDelete: 'cascade' })
      .$type<SessionId>(),
    messageId: uuid('message_id').$type<MessageId>(),
    profileId: text('profile_id').notNull().$type<ModelProfileId>(),
    purpose: text('purpose').notNull().$type<LlmCallPurpose>(),
    promptSnapshot: jsonb('prompt_snapshot').$type<unknown>(),
    promptTokens: integer('prompt_tokens'),
    cachedTokensEst: integer('cached_tokens_est'),
    completionTokens: integer('completion_tokens'),
    ttftMs: integer('ttft_ms'),
    totalMs: integer('total_ms'),
    rerankApplied: boolean('rerank_applied').notNull().default(false),
    rerankProvider: text('rerank_provider'),
    rerankMs: integer('rerank_ms'),
    fallbackReason: text('fallback_reason'),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [
    enumCheck('llm_calls_purpose_check', t.purpose, LLM_CALL_PURPOSES),
    index('llm_calls_session_created_idx').on(t.sessionId, t.createdAt),
    index('llm_calls_message_id_idx').on(t.messageId),
  ],
);
