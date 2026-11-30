import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { selectableChatProfile } from '@lcc/adapters';
import type { TokenEstimator } from '@lcc/adapters';
import type { CurrentUser } from '@lcc/core';
import type { ChatRepository, SendMessageOutcome, SentMessageIds, SessionRepository } from '@lcc/db';
import { API_ERROR_CODES, assertNever, generationIdForMessage, newMessageId } from '@lcc/shared';
import type { IdempotencyKey, ModelsConfig, SendMessageResponse, SessionId } from '@lcc/shared';
import { createHash } from 'node:crypto';

import { buildChatContext } from '../chat-context/context-builder.js';
import { ApiHttpException } from '../common/api-http.exception.js';
import { MODELS_CONFIG } from '../config/env.module.js';
import { CURRENT_USER } from '../infra/current-user.module.js';
import { SESSION_NOT_FOUND_MESSAGE, SESSION_REPOSITORY } from '../sessions/sessions.service.js';
import { TOKEN_ESTIMATOR } from '../tokenizer/token-estimator.module.js';
import { CHAT_REPOSITORY } from './chat.tokens.js';
import { GenerationRegistry, shuttingDownException } from './generation-registry.js';
import { GenerationRunner } from './generation-runner.js';
import { InMemoryGenerationBuffer } from './in-memory-generation-buffer.js';

// POST /api/sessions/:id/messages 처리 (생성은 POST에서 시작한다. GET stream은 구독만 한다).
// 오류 우선순위 (훅 421/403/415/413과 400 검증 다음):
//   503 종료 중 → 404 대화 → 멱등 200 재응답 / 422 키 재사용 → 409 생성 중 → 422 모델 없음 → 422 컨텍스트 초과 → 409 리프/모델 변경
// 로그는 남기지 않는다 (거부는 pino-http 요청 로그의 상태 코드로 남는다). 내용·키 값은 어디에도 기록하지 않는다.

export const GENERATION_IN_PROGRESS_MESSAGE = '다른 창에서 응답을 만들고 있습니다. 완료된 뒤 다시 보내 주세요.';
export const CONTEXT_OVERFLOW_MESSAGE =
  '메시지나 캐릭터 설정이 이 모델에 너무 깁니다. 메시지를 줄이거나 컨텍스트가 더 긴 모델을 선택하세요.';
export const IDEMPOTENCY_KEY_REUSED_MESSAGE = '같은 요청 키가 다른 메시지에 이미 사용되었습니다.';
export const MODEL_NOT_AVAILABLE_MESSAGE = '이 대화의 모델을 사용할 수 없습니다. 다른 모델을 선택하세요.';
export const LEAF_CHANGED_MESSAGE = '대화가 다른 곳에서 바뀌었습니다. 최신 메시지를 확인한 뒤 다시 보내 주세요.';

// 요청 지문 버전. 지문 구성을 바꾸면 올린다 (이전 키와 비교되지 않게)
const REQUEST_HASH_VERSION = 'send-message:v1';

export function sendRequestHash(sessionId: SessionId, content: string): string {
  return createHash('sha256').update(JSON.stringify([REQUEST_HASH_VERSION, sessionId, content])).digest('hex');
}

export interface SendMessageResult {
  // 202 = 새 생성 시작, 200 = 같은 요청의 재전송 (저장된 ID)
  readonly status: HttpStatus.ACCEPTED | HttpStatus.OK;
  readonly body: SendMessageResponse;
}

function responseBody(ids: SentMessageIds): SendMessageResponse {
  return {
    generationId: generationIdForMessage(ids.assistantMessageId),
    userMessageId: ids.userMessageId,
    assistantMessageId: ids.assistantMessageId,
  };
}

function sessionNotFound(): ApiHttpException {
  return new ApiHttpException(HttpStatus.NOT_FOUND, API_ERROR_CODES.NOT_FOUND, SESSION_NOT_FOUND_MESSAGE);
}

function keyReused(): ApiHttpException {
  return new ApiHttpException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    API_ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
    IDEMPOTENCY_KEY_REUSED_MESSAGE,
  );
}

function generationInProgress(): ApiHttpException {
  return new ApiHttpException(HttpStatus.CONFLICT, API_ERROR_CODES.GENERATION_IN_PROGRESS, GENERATION_IN_PROGRESS_MESSAGE);
}

// 저장하지 않은 전송 결과 → HTTP 오류
function rejectedOutcome(
  outcome: Exclude<SendMessageOutcome, { readonly kind: 'created' } | { readonly kind: 'replayed' }>,
): ApiHttpException {
  switch (outcome.kind) {
    case 'key_reused':
      return keyReused();
    case 'generation_in_progress':
      return generationInProgress();
    case 'leaf_changed':
      return new ApiHttpException(HttpStatus.CONFLICT, API_ERROR_CODES.CONFLICT, LEAF_CHANGED_MESSAGE);
    case 'not_found':
      return sessionNotFound();
    default:
      return assertNever(outcome);
  }
}

@Injectable()
export class ChatService {
  constructor(
    @Inject(SESSION_REPOSITORY) private readonly sessions: SessionRepository,
    @Inject(CHAT_REPOSITORY) private readonly chat: ChatRepository,
    @Inject(CURRENT_USER) private readonly currentUser: CurrentUser,
    @Inject(MODELS_CONFIG) private readonly models: ModelsConfig,
    @Inject(TOKEN_ESTIMATOR) private readonly estimator: TokenEstimator,
    @Inject(GenerationRegistry) private readonly registry: GenerationRegistry,
    @Inject(InMemoryGenerationBuffer) private readonly buffer: InMemoryGenerationBuffer,
    @Inject(GenerationRunner) private readonly runner: GenerationRunner,
  ) {}

  async send(sessionId: SessionId, idempotencyKey: IdempotencyKey, content: string): Promise<SendMessageResult> {
    // (0) 종료 중이면 새 전송을 받지 않는다 (503). 검사 뒤에 종료가 시작돼도 러너는 activate 시점에 중단된다
    if (this.registry.shuttingDown) {
      throw shuttingDownException();
    }
    const owner = this.currentUser.get();

    // (1) 컨텍스트 원천 (한 스냅샷)
    const readStartedAt = performance.now();
    const source = await this.sessions.getChatContextSource(owner, sessionId);
    const contextReadMs = performance.now() - readStartedAt;
    if (!source.ok) {
      throw sessionNotFound();
    }
    const ctx = source.value;

    // (2) 멱등 사전 조회 (전송 트랜잭션 안에서 다시 확인한다)
    const requestHash = sendRequestHash(sessionId, content);
    const existing = await this.chat.findIdempotency(owner, idempotencyKey);
    if (existing !== undefined) {
      if (existing.sessionId === sessionId && existing.requestHash === requestHash) {
        return { status: HttpStatus.OK, body: responseBody(existing) };
      }
      throw keyReused();
    }

    // (3) 살아 있는 생성이 리프면 409 (주인 없는 streaming 리프는 트랜잭션 안에서 정리된다)
    const leaf = ctx.activePath.at(-1);
    if (leaf?.id === ctx.activeLeafId && leaf.status === 'streaming' && this.registry.isLive(leaf.id)) {
      throw generationInProgress();
    }

    // (4) 모델 프로필 (레지스트리에서 사라졌으면 422)
    const profile = selectableChatProfile(this.models, ctx.modelProfileId, 'chat');
    if (profile === undefined) {
      throw new ApiHttpException(
        HttpStatus.UNPROCESSABLE_ENTITY,
        API_ERROR_CODES.MODEL_NOT_AVAILABLE,
        MODEL_NOT_AVAILABLE_MESSAGE,
      );
    }

    // (5) 컨텍스트 조립 (동기). 기록은 스냅샷의 활성 경로 전체이며 빌더가 상태 필터를 적용한다
    // (생성 중인 리프와 실패한 응답은 빠진다)
    const buildStartedAt = performance.now();
    const built = buildChatContext({
      characterName: ctx.character.name,
      version: ctx.characterVersion,
      persona: ctx.persona,
      profile,
      history: ctx.activePath,
      latestUserMessage: content,
      estimator: this.estimator,
    });
    const contextBuildMs = performance.now() - buildStartedAt;
    if (!built.ok) {
      throw new ApiHttpException(HttpStatus.UNPROCESSABLE_ENTITY, API_ERROR_CODES.CONTEXT_OVERFLOW, CONTEXT_OVERFLOW_MESSAGE);
    }
    const context = built.value;

    // (6) ID 발급 (UUIDv7: user가 assistant보다 앞선다) 후 트랜잭션 전에 생성 중으로 예약한다
    const userMessageId = newMessageId();
    const assistantMessageId = newMessageId();
    this.registry.reserve(assistantMessageId);
    let started = false;
    try {
      const outcome = await this.chat.sendMessage(
        owner,
        {
          sessionId,
          idempotencyKey,
          requestHash,
          content,
          userMessageId,
          assistantMessageId,
          expectedLeafId: ctx.activeLeafId,
          expectedModelProfileId: ctx.modelProfileId,
        },
        this.registry.isLive,
      );
      if (outcome.kind === 'replayed') {
        return { status: HttpStatus.OK, body: responseBody(outcome.ids) };
      }
      if (outcome.kind !== 'created') {
        throw rejectedOutcome(outcome);
      }
      const created = outcome.ids;

      // (7) 커밋 후: 202 전에 버퍼를 열어 직후의 스트림 GET이 404가 되지 않게 하고 러너를 분리 실행한다
      const generationId = generationIdForMessage(created.assistantMessageId);
      this.buffer.open(generationId, owner, {
        generationId,
        userMessageId: created.userMessageId,
        assistantMessageId: created.assistantMessageId,
        modelProfileId: profile.id,
        context: {
          truncated: context.truncated,
          excludedCount: context.excludedCount,
          firstIncludedMessageId: context.firstIncludedMessageId,
        },
      });
      this.runner.start({
        generationId,
        sessionId,
        assistantMessageId: created.assistantMessageId,
        profile,
        context,
        contextReadMs,
        contextBuildMs,
      });
      started = true;
      return { status: HttpStatus.ACCEPTED, body: responseBody(created) };
    } finally {
      if (!started) {
        this.registry.release(assistantMessageId);
      }
    }
  }
}
