import type { GenerationId, Result } from '@lcc/shared';

import type { LlmFinishReason, LlmUsage } from './llm-provider.js';

// 스트리밍 생성 버퍼 포트 (로컬: 인메모리, 프로덕션: Redis Streams).
// SSE 연결이 끊겨도 생성은 계속되며, 클라이언트는 offset(Last-Event-ID)부터 재개한다.

export interface BufferedTokenEvent {
  readonly type: 'token';
  readonly offset: number;
  readonly text: string;
}

export interface BufferedDoneEvent {
  readonly type: 'done';
  readonly offset: number;
  readonly finishReason: LlmFinishReason;
  readonly usage: LlmUsage | null;
}

export interface BufferedErrorEvent {
  readonly type: 'error';
  readonly offset: number;
  readonly code: string;
  readonly message: string;
}

export interface BufferedBlockedEvent {
  readonly type: 'blocked';
  readonly offset: number;
  readonly reason: string;
}

export type BufferedEvent = BufferedTokenEvent | BufferedDoneEvent | BufferedErrorEvent | BufferedBlockedEvent;

export type GenerationTerminal =
  | { readonly type: 'done'; readonly finishReason: LlmFinishReason; readonly usage: LlmUsage | null }
  | { readonly type: 'blocked'; readonly reason: string };

export interface GenerationFailure {
  readonly code: string;
  readonly message: string;
}

export type GenerationBufferError =
  | { readonly kind: 'unknown_generation'; readonly message: string }
  | { readonly kind: 'already_finished'; readonly message: string };

export interface GenerationBuffer {
  // 토큰을 추가하고 부여된 offset을 반환한다
  append(generationId: GenerationId, text: string): Result<number, GenerationBufferError>;
  complete(generationId: GenerationId, terminal: GenerationTerminal): Result<void, GenerationBufferError>;
  fail(generationId: GenerationId, failure: GenerationFailure): Result<void, GenerationBufferError>;
  // fromOffset 이후 이벤트를 재생한 뒤 종료 이벤트까지 실시간으로 이어서 내보낸다
  read(generationId: GenerationId, fromOffset: number, signal: AbortSignal): AsyncIterable<BufferedEvent>;
}
