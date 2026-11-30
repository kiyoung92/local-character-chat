import { Inject, Injectable } from '@nestjs/common';
import type { BeforeApplicationShutdown, OnApplicationBootstrap } from '@nestjs/common';
import { llmChatFailureOf } from '@lcc/adapters';
import type { ServerEnv } from '@lcc/adapters';
import type { LlmChatFailure, LlmDoneChunk, LlmProvider } from '@lcc/core';
import type { ChatRepository } from '@lcc/db';
import { assertNever, generationErrorMessage } from '@lcc/shared';
import type {
  ChatModelProfile,
  FinishReason,
  GenerationErrorCode,
  GenerationId,
  MessageId,
  SessionId,
} from '@lcc/shared';
import type { Logger } from 'pino';

import type { ChatContext } from '../chat-context/context-builder.js';
import { ROOT_LOGGER, SERVER_ENV } from '../config/env.module.js';
import { LLM_PROVIDER } from '../infra/llm.module.js';
import { CHAT_REPOSITORY } from './chat.tokens.js';
import { buildGenerationLog } from './generation-log.js';
import type { GenerationOutcome } from './generation-log.js';
import { GenerationRegistry } from './generation-registry.js';
import { GenerationStreams } from './generation-streams.js';
import { InMemoryGenerationBuffer } from './in-memory-generation-buffer.js';
import { toLlmChatRequest } from './llm-request.js';

// 생성 러너 (프로세스 안, 구독자와 무관하게 끝까지 실행한다: SSE 연결이 모두 끊겨도 LLM 호출을 중단하지 않는다).
// 순서 규칙: DB에 완료를 저장한 "뒤" 버퍼에 done을 넣는다 (done을 받은 클라이언트가 다시 읽으면 완료된 행이 보인다).
// 실패 시에는 부분 응답을 failed 행으로 저장한 뒤 error 이벤트를 넣는다.
// 중단(abort)은 첫 토큰 제한 시간, 토큰 간 유휴 제한 시간, 앱 종료에서만 일어난다.

// 종료 시 실패 저장을 기다리는 최대 시간
export const GENERATION_SHUTDOWN_WAIT_MS = 3000;

export type GenerationTimeoutPhase = 'first_token' | 'idle';

export class GenerationTimeoutError extends Error {
  override readonly name = 'GenerationTimeoutError';

  constructor(readonly phase: GenerationTimeoutPhase) {
    super(`generation ${phase === 'first_token' ? 'first token' : 'idle'} timeout`);
  }
}

export class GenerationShutdownError extends Error {
  override readonly name = 'GenerationShutdownError';

  constructor() {
    super('generation interrupted by shutdown');
  }
}

export interface GenerationJob {
  readonly generationId: GenerationId;
  readonly sessionId: SessionId;
  readonly assistantMessageId: MessageId;
  readonly profile: ChatModelProfile;
  readonly context: ChatContext;
  readonly contextReadMs: number;
  readonly contextBuildMs: number;
}

function failureCode(failure: LlmChatFailure): GenerationErrorCode {
  switch (failure.kind) {
    case 'connection':
      return 'ollama_unavailable';
    case 'model_not_installed':
      return 'model_not_installed';
    case 'http_status':
    case 'invalid_response':
    case 'stream_error':
      return 'internal';
    default:
      return assertNever(failure);
  }
}

// 실패 분류: 러너가 건 abort 사유 → 제공자 실패 종류 → 그 밖은 internal
export function classifyGenerationFailure(error: unknown, signal: AbortSignal): GenerationErrorCode {
  if (signal.aborted) {
    const reason: unknown = signal.reason;
    if (reason instanceof GenerationTimeoutError) {
      return 'timeout';
    }
    if (reason instanceof GenerationShutdownError) {
      return 'interrupted';
    }
  }
  const failure = llmChatFailureOf(error);
  return failure === undefined ? 'internal' : failureCode(failure);
}

// 제공자 출력에서 NUL(U+0000)을 제거한다. PostgreSQL text 열은 NUL을 저장할 수 없어(22P05/22021)
// 완료·실패 저장이 모두 실패하고 행이 streaming으로 남는다. 대체 문자(U+FFFD) 대신 제거를 택했다:
// 화면에 보이지 않는 제어 문자라 흔적을 남길 이유가 없고, 스트림과 DB 내용이 같은 규칙으로 맞춰진다.
export function stripNul(text: string): string {
  return text.includes('\u0000') ? text.replaceAll('\u0000', '') : text;
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });
}

@Injectable()
export class GenerationRunner implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly running = new Map<GenerationId, Promise<void>>();
  private readonly logger: Logger;

  constructor(
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
    @Inject(CHAT_REPOSITORY) private readonly chat: ChatRepository,
    @Inject(InMemoryGenerationBuffer) private readonly buffer: InMemoryGenerationBuffer,
    @Inject(GenerationRegistry) private readonly registry: GenerationRegistry,
    @Inject(GenerationStreams) private readonly streams: GenerationStreams,
    @Inject(SERVER_ENV) private readonly env: ServerEnv,
    @Inject(ROOT_LOGGER) rootLogger: Logger,
  ) {
    this.logger = rootLogger.child({ context: 'GenerationRunner' });
  }

  // 부팅 정리 (listen 전): 이전 프로세스가 남긴 streaming 행을 failed(interrupted)로 바꾼다.
  // DB 오류는 치명적이지 않다: 전송 트랜잭션의 오래된 리프 정리가 같은 역할을 한다.
  // 단일 인스턴스 전제: 같은 DB를 쓰는 다른 api 프로세스가 있으면 그 프로세스의 생성 중인 행도 정리된다.
  async onApplicationBootstrap(): Promise<void> {
    try {
      const count = await this.chat.failOrphanedGenerations();
      this.logger.info({ count }, 'orphaned generations swept');
    } catch (error: unknown) {
      this.logger.warn({ errName: errorName(error) }, 'orphaned generation sweep failed');
    }
  }

  // 종료: 러너를 모두 중단하고(→ failed/interrupted 저장) 최대 GENERATION_SHUTDOWN_WAIT_MS 기다린 뒤 스트림을 닫는다.
  // pg 풀은 이 뒤의 onApplicationShutdown에서 닫힌다.
  async beforeApplicationShutdown(): Promise<void> {
    // 이후의 새 전송·스트림은 503으로 거부되고, 종료 대기 중에 시작된 러너도 activate 시점에 중단된다
    this.registry.beginShutdown(new GenerationShutdownError());
    const pending = [...this.running.values()];
    if (pending.length > 0) {
      await Promise.race([Promise.allSettled(pending), sleep(GENERATION_SHUTDOWN_WAIT_MS)]);
    }
    this.streams.closeAll();
  }

  get runningCount(): number {
    return this.running.size;
  }

  // 실행 중인 생성이 모두 끝날 때까지 기다린다 (테스트·종료 처리용)
  async whenIdle(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.allSettled([...this.running.values()]);
    }
  }

  // 분리 실행한다 (호출자는 기다리지 않는다). 오류는 모두 run 안에서 처리된다
  start(job: GenerationJob): void {
    const promise = this.run(job).finally(() => {
      this.running.delete(job.generationId);
    });
    this.running.set(job.generationId, promise);
  }

  // 실패 저장. 부분 응답과 함께 저장하다 실패하면 내용 없이('') 한 번 더 시도한다 (행이 streaming으로 남지 않게)
  private async persistFailure(job: GenerationJob, partial: string, code: GenerationErrorCode): Promise<void> {
    const attempts = partial === '' ? [''] : [partial, ''];
    for (const content of attempts) {
      try {
        await this.chat.failGeneration({
          sessionId: job.sessionId,
          assistantMessageId: job.assistantMessageId,
          content,
          errorCode: code,
        });
        return;
      } catch (persistError: unknown) {
        this.logger.warn(
          { generationId: job.generationId, errName: errorName(persistError), withPartial: content !== '' },
          'failed to persist generation failure',
        );
      }
    }
  }

  private async run(job: GenerationJob): Promise<void> {
    const startedAt = performance.now();
    const controller = new AbortController();
    this.registry.activate(job.assistantMessageId, controller);

    let timer: NodeJS.Timeout | undefined;
    const arm = (phase: GenerationTimeoutPhase, ms: number): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        controller.abort(new GenerationTimeoutError(phase));
      }, ms);
    };

    let text = '';
    let firstTokenAt: number | null = null;
    let done: LlmDoneChunk | undefined;
    let outcome: GenerationOutcome = 'internal';
    let finishReason: FinishReason | null = null;

    try {
      arm('first_token', this.env.generationStartTimeoutMs);
      for await (const chunk of this.llm.chat(toLlmChatRequest(job.profile, job.context), controller.signal)) {
        arm('idle', this.env.generationIdleTimeoutMs);
        if (chunk.type === 'done') {
          done = chunk;
          break;
        }
        firstTokenAt ??= performance.now();
        // NUL은 버퍼에 넣기 전에 제거한다 (스트림 텍스트와 DB 내용이 같아야 한다)
        const piece = stripNul(chunk.text);
        if (piece !== '') {
          text += piece;
          this.buffer.append(job.generationId, piece);
        }
      }
      clearTimeout(timer);
      if (done === undefined) {
        throw new Error('llm stream ended without a done chunk');
      }

      const persisted = await this.chat.completeGeneration({
        sessionId: job.sessionId,
        assistantMessageId: job.assistantMessageId,
        content: text,
        promptTokens: done.usage.promptTokens,
        completionTokens: done.usage.completionTokens,
        finishReason: done.finishReason,
      });
      if (persisted) {
        outcome = 'complete';
        finishReason = done.finishReason;
        this.buffer.complete(job.generationId, { type: 'done', finishReason: done.finishReason, usage: done.usage });
      } else {
        // 행이 이미 정리됨(다른 경로가 failed로 바꿈): 완료로 알리지 않는다
        this.logger.warn({ generationId: job.generationId }, 'generation row was no longer streaming');
        this.buffer.fail(job.generationId, { code: 'internal', message: generationErrorMessage('internal', job.profile.model) });
      }
    } catch (error: unknown) {
      clearTimeout(timer);
      const code = classifyGenerationFailure(error, controller.signal);
      outcome = code;
      if (code === 'internal') {
        this.logger.warn({ generationId: job.generationId, errName: errorName(error) }, 'generation failed');
      }
      await this.persistFailure(job, text, code);
      this.buffer.fail(job.generationId, { code, message: generationErrorMessage(code, job.profile.model) });
    } finally {
      clearTimeout(timer);
      this.registry.release(job.assistantMessageId);
      this.logger.info(
        buildGenerationLog({
          generationId: job.generationId,
          sessionId: job.sessionId,
          profileId: job.profile.id,
          outcome,
          finishReason,
          context: job.context,
          usage: done?.usage ?? null,
          contextReadMs: job.contextReadMs,
          contextBuildMs: job.contextBuildMs,
          firstTokenMs: firstTokenAt === null ? null : firstTokenAt - startedAt,
          totalMs: performance.now() - startedAt,
        }),
        'generation finished',
      );
    }
  }
}
