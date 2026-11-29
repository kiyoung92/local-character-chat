import type { LlmCallPurpose, MessageId, ModelProfileId, SessionId } from '@lcc/shared';

import type { LlmChatMessage, LlmSamplingOptions } from './llm-provider.js';

// 관측 포트 (로컬: llm_calls + JSON 로그, 프로덕션: Langfuse + Prometheus).
// 기록은 비동기(outbox -> trace-writer)이며 호출자를 막지 않는다.

export interface LlmPromptSnapshot {
  readonly messages: readonly LlmChatMessage[];
  readonly numCtx: number;
  readonly options: LlmSamplingOptions;
}

export interface LlmCallRecord {
  readonly sessionId: SessionId | null;
  readonly messageId: MessageId | null;
  readonly profileId: ModelProfileId;
  readonly purpose: LlmCallPurpose;
  readonly promptSnapshot: LlmPromptSnapshot | null;
  readonly promptTokens: number | null;
  readonly cachedTokensEst: number | null;
  readonly completionTokens: number | null;
  readonly ttftMs: number | null;
  readonly totalMs: number | null;
  readonly rerankApplied: boolean;
  readonly rerankProvider: string | null;
  readonly rerankMs: number | null;
  readonly fallbackReason: string | null;
  readonly error: string | null;
}

export type SpanAttributeValue = string | number | boolean;

export type SpanAttributes = Readonly<Record<string, SpanAttributeValue>>;

export interface Span {
  setAttribute(key: string, value: SpanAttributeValue): void;
  recordError(message: string): void;
  end(): void;
}

export interface Tracer {
  recordLlmCall(record: LlmCallRecord): void;
  span(name: string, attributes?: SpanAttributes): Span;
}
