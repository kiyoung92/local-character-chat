import { Injectable } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import type {
  BufferedEvent,
  GenerationBuffer,
  GenerationBufferError,
  GenerationFailure,
  GenerationTerminal,
} from '@lcc/core';
import { assertNever, err, ok } from '@lcc/shared';
import type { GenerationId, GenerationMetaEvent, Result, UserId } from '@lcc/shared';

// 프로세스 메모리 생성 버퍼 (GenerationBuffer 포트 구현, 단일 api 인스턴스 전제).
// - 전송 POST가 202 전에 open하므로, 202 직후의 스트림 GET은 404가 되지 않는다
// - 종료 이벤트 뒤 GENERATION_BUFFER_RETENTION_MS 동안 보관해 늦은 구독자도 처음부터 재생한다
// - 생성 한 건의 동시 구독자는 GENERATION_MAX_SUBSCRIBERS까지
// 토큰은 메모리에만 있으므로 프로세스가 죽으면 사라진다 (부팅 정리가 행을 failed로 바꾼다).

export const GENERATION_BUFFER_RETENTION_MS = 60_000;
export const GENERATION_MAX_SUBSCRIBERS = 10;

interface BufferEntry {
  readonly ownerId: UserId;
  readonly meta: GenerationMetaEvent;
  readonly events: BufferedEvent[];
  finished: boolean;
  subscribers: number;
  // 새 이벤트/종료/정리를 기다리는 읽기 쪽 깨우기 함수
  readonly waiters: Set<() => void>;
  evictionTimer: NodeJS.Timeout | undefined;
}

export type GenerationSubscribeError = { readonly kind: 'not_found' } | { readonly kind: 'too_many_subscribers' };

export interface GenerationSubscription {
  readonly meta: GenerationMetaEvent;
  // 구독 수를 되돌린다 (여러 번 호출해도 한 번만 반영)
  readonly release: () => void;
}

function unknownGeneration(): GenerationBufferError {
  return { kind: 'unknown_generation', message: 'generation is not buffered' };
}

function alreadyFinished(): GenerationBufferError {
  return { kind: 'already_finished', message: 'generation has already finished' };
}

@Injectable()
export class InMemoryGenerationBuffer implements GenerationBuffer, OnApplicationShutdown {
  private readonly entries = new Map<GenerationId, BufferEntry>();

  constructor(private readonly retentionMs: number = GENERATION_BUFFER_RETENTION_MS) {}

  // 생성 시작 전에 메타데이터와 함께 등록한다 (이미 있으면 오류: generationId는 assistant 메시지 ID라 유일하다)
  open(generationId: GenerationId, ownerId: UserId, meta: GenerationMetaEvent): void {
    if (this.entries.has(generationId)) {
      throw new Error('generation buffer entry already exists');
    }
    this.entries.set(generationId, {
      ownerId,
      meta,
      events: [],
      finished: false,
      subscribers: 0,
      waiters: new Set(),
      evictionTimer: undefined,
    });
  }

  // 다른 사용자의 생성은 없는 것으로 본다 (존재 여부를 드러내지 않는다)
  lookup(ownerId: UserId, generationId: GenerationId): GenerationMetaEvent | undefined {
    const entry = this.entries.get(generationId);
    return entry?.ownerId === ownerId ? entry.meta : undefined;
  }

  subscribe(ownerId: UserId, generationId: GenerationId): Result<GenerationSubscription, GenerationSubscribeError> {
    const entry = this.entries.get(generationId);
    if (entry?.ownerId !== ownerId) {
      return err({ kind: 'not_found' });
    }
    if (entry.subscribers >= GENERATION_MAX_SUBSCRIBERS) {
      return err({ kind: 'too_many_subscribers' });
    }
    entry.subscribers += 1;
    let released = false;
    return ok({
      meta: entry.meta,
      release: () => {
        if (!released) {
          released = true;
          entry.subscribers -= 1;
        }
      },
    });
  }

  append(generationId: GenerationId, text: string): Result<number, GenerationBufferError> {
    const entry = this.entries.get(generationId);
    if (entry === undefined) {
      return err(unknownGeneration());
    }
    if (entry.finished) {
      return err(alreadyFinished());
    }
    const offset = entry.events.length;
    entry.events.push({ type: 'token', offset, text });
    this.notify(entry);
    return ok(offset);
  }

  complete(generationId: GenerationId, terminal: GenerationTerminal): Result<void, GenerationBufferError> {
    return this.finish(generationId, (offset): BufferedEvent => {
      switch (terminal.type) {
        case 'done':
          return { type: 'done', offset, finishReason: terminal.finishReason, usage: terminal.usage };
        case 'blocked':
          return { type: 'blocked', offset, reason: terminal.reason };
        default:
          return assertNever(terminal);
      }
    });
  }

  fail(generationId: GenerationId, failure: GenerationFailure): Result<void, GenerationBufferError> {
    return this.finish(generationId, (offset) => ({
      type: 'error',
      offset,
      code: failure.code,
      message: failure.message,
    }));
  }

  // fromOffset부터 재생한 뒤 종료 이벤트까지 실시간으로 이어서 내보낸다.
  // signal이 abort되거나 항목이 정리되면 조용히 끝난다 (구독자 연결 종료는 생성에 영향을 주지 않는다)
  async *read(generationId: GenerationId, fromOffset: number, signal: AbortSignal): AsyncGenerator<BufferedEvent, void, undefined> {
    let index = Math.max(0, fromOffset);
    // yield 뒤에는 구독자가 끊었을 수 있으므로 매번 다시 읽는다 (속성 좁히기에 기대지 않는다)
    const aborted = (): boolean => signal.aborted;
    for (;;) {
      if (aborted()) {
        return;
      }
      const entry = this.entries.get(generationId);
      if (entry === undefined) {
        return;
      }
      while (index < entry.events.length) {
        const event = entry.events[index];
        index += 1;
        if (event !== undefined) {
          yield event;
        }
        if (aborted()) {
          return;
        }
      }
      if (entry.finished) {
        return;
      }
      await this.waitForChange(entry, signal);
    }
  }

  onApplicationShutdown(): void {
    // 정리 타이머를 멈추고 기다리는 읽기 쪽을 모두 깨운다
    for (const [generationId, entry] of this.entries) {
      clearTimeout(entry.evictionTimer);
      this.entries.delete(generationId);
      this.notify(entry);
    }
  }

  private finish(
    generationId: GenerationId,
    build: (offset: number) => BufferedEvent,
  ): Result<void, GenerationBufferError> {
    const entry = this.entries.get(generationId);
    if (entry === undefined) {
      return err(unknownGeneration());
    }
    if (entry.finished) {
      return err(alreadyFinished());
    }
    entry.events.push(build(entry.events.length));
    entry.finished = true;
    this.notify(entry);
    this.scheduleEviction(generationId, entry);
    return ok(undefined);
  }

  private scheduleEviction(generationId: GenerationId, entry: BufferEntry): void {
    const timer = setTimeout(() => {
      if (this.entries.get(generationId) === entry) {
        this.entries.delete(generationId);
        this.notify(entry);
      }
    }, this.retentionMs);
    // 보관 타이머가 프로세스 종료를 붙잡지 않게 한다
    timer.unref();
    entry.evictionTimer = timer;
  }

  private notify(entry: BufferEntry): void {
    const waiters = [...entry.waiters];
    entry.waiters.clear();
    for (const wake of waiters) {
      wake();
    }
  }

  private waitForChange(entry: BufferEntry, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      const wake = (): void => {
        signal.removeEventListener('abort', wake);
        entry.waiters.delete(wake);
        resolve();
      };
      entry.waiters.add(wake);
      signal.addEventListener('abort', wake, { once: true });
    });
  }
}
