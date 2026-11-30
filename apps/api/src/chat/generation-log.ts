import type { LlmUsage } from '@lcc/core';
import type {
  FinishReason,
  GenerationErrorCode,
  GenerationId,
  ModelProfileId,
  SessionId,
  TokenEstimateMethod,
} from '@lcc/shared';

import type { ChatContext } from '../chat-context/context-builder.js';

// 생성 한 건마다 남기는 한 줄 로그('generation finished')의 필드.
// 숫자, 열거값, ID만 담는다: 메시지/캐릭터/페르소나 내용, 모델 오류 본문, Idempotency-Key 값은 넣지 않는다.

export type GenerationOutcome = 'complete' | GenerationErrorCode;

export interface GenerationLogInput {
  readonly generationId: GenerationId;
  readonly sessionId: SessionId;
  readonly profileId: ModelProfileId;
  readonly outcome: GenerationOutcome;
  readonly finishReason: FinishReason | null;
  readonly context: ChatContext;
  readonly usage: LlmUsage | null;
  readonly contextReadMs: number;
  readonly contextBuildMs: number;
  readonly firstTokenMs: number | null;
  readonly totalMs: number;
}

export interface GenerationLogFields {
  readonly generationId: GenerationId;
  readonly sessionId: SessionId;
  readonly profileId: ModelProfileId;
  readonly outcome: GenerationOutcome;
  readonly finishReason: FinishReason | null;
  readonly estimatedPromptTokens: number;
  readonly promptEvalCount: number | null;
  readonly promptEvalCachedCount: number | null;
  readonly evalCount: number | null;
  // promptEvalCount / estimatedPromptTokens (소수 셋째 자리). 둘 중 하나가 없거나 추정이 0이면 null
  readonly estimateRatio: number | null;
  readonly includedCount: number;
  readonly excludedCount: number;
  readonly estimateMethod: TokenEstimateMethod;
  readonly tokenizerMatchesProfile: boolean;
  readonly contextReadMs: number;
  readonly contextBuildMs: number;
  readonly firstTokenMs: number | null;
  readonly totalMs: number;
}

function roundMs(ms: number): number {
  return Math.round(ms);
}

function estimateRatio(promptEvalCount: number | null, estimated: number): number | null {
  if (promptEvalCount === null || estimated <= 0) {
    return null;
  }
  return Math.round((promptEvalCount / estimated) * 1000) / 1000;
}

export function buildGenerationLog(input: GenerationLogInput): GenerationLogFields {
  const promptEvalCount = input.usage?.promptTokens ?? null;
  return {
    generationId: input.generationId,
    sessionId: input.sessionId,
    profileId: input.profileId,
    outcome: input.outcome,
    finishReason: input.finishReason,
    estimatedPromptTokens: input.context.estimatedPromptTokens,
    promptEvalCount,
    promptEvalCachedCount: input.usage?.promptCachedTokens ?? null,
    evalCount: input.usage?.completionTokens ?? null,
    estimateRatio: estimateRatio(promptEvalCount, input.context.estimatedPromptTokens),
    includedCount: input.context.includedCount,
    excludedCount: input.context.excludedCount,
    estimateMethod: input.context.estimate.method,
    tokenizerMatchesProfile: input.context.estimate.tokenizerMatchesProfile,
    contextReadMs: roundMs(input.contextReadMs),
    contextBuildMs: roundMs(input.contextBuildMs),
    firstTokenMs: input.firstTokenMs === null ? null : roundMs(input.firstTokenMs),
    totalMs: roundMs(input.totalMs),
  };
}
