import type { EventEnvelope, Result } from '@lcc/shared';

// 이벤트 소비 포트. at-least-once: 핸들러가 DB 커밋을 마친 뒤 오프셋을 커밋한다.

export interface ConsumedEvent {
  readonly topic: string;
  readonly partition: number;
  // Kafka 오프셋은 64비트이므로 문자열로 다룬다
  readonly offset: string;
  readonly key: string | null;
  readonly envelope: EventEnvelope;
  readonly headers: ReadonlyMap<string, string>;
  // x-attempt 헤더 (첫 시도 = 1)
  readonly attempt: number;
}

export interface RetryableHandlerError {
  readonly kind: 'retryable';
  readonly message: string;
}

// 재시도해도 성공할 수 없음 -> 바로 DLQ
export interface FatalHandlerError {
  readonly kind: 'fatal';
  readonly message: string;
}

export type EventHandlerError = RetryableHandlerError | FatalHandlerError;

export type EventHandler = (event: ConsumedEvent, signal: AbortSignal) => Promise<Result<void, EventHandlerError>>;

export interface EventConsumer {
  start(handler: EventHandler): Promise<void>;
  // GPU lease 동안 백그라운드 consumer를 멈추고 해제 시 재개한다
  pause(): void;
  resume(): void;
  stop(): Promise<void>;
}
