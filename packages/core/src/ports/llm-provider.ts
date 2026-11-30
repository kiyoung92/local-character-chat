import type { MessageRole, ModelProfileId, Result } from '@lcc/shared';

import type { PortError } from './errors.js';

// LLM 채팅 생성 포트 (로컬: Ollama /api/chat, 프로덕션: vLLM/SGLang)

export interface LlmChatMessage {
  readonly role: MessageRole;
  readonly content: string;
}

export interface LlmSamplingOptions {
  readonly think?: boolean;
  readonly temperature?: number;
  readonly topP?: number;
  readonly topK?: number;
  readonly repeatPenalty?: number;
  readonly seed?: number;
  // 최대 생성 토큰 수 (Ollama num_predict)
  readonly maxTokens?: number;
}

export interface LlmChatRequest {
  readonly profileId: ModelProfileId;
  readonly model: string;
  readonly messages: readonly LlmChatMessage[];
  // 프로필 단위 고정값
  readonly numCtx: number;
  readonly options: LlmSamplingOptions;
  // 구조화 출력이 필요할 때의 JSON Schema (요약/사실 추출). 어댑터가 그대로 전달한다.
  readonly jsonSchema?: Readonly<Record<string, unknown>>;
}

export type LlmFinishReason = 'stop' | 'length';

export interface LlmUsage {
  // 프롬프트 평가 토큰 수 (Ollama prompt_eval_count). 제공자가 보내지 않으면 null
  readonly promptTokens: number | null;
  // 프롬프트 캐시에서 재사용된 토큰 수 (Ollama prompt_eval_cached_count). 제공자가 보내지 않으면 null
  readonly promptCachedTokens: number | null;
  readonly completionTokens: number;
  readonly promptEvalMs: number | null;
  readonly evalMs: number | null;
  readonly totalMs: number | null;
}

export interface LlmTokenChunk {
  readonly type: 'token';
  readonly text: string;
}

export interface LlmDoneChunk {
  readonly type: 'done';
  readonly finishReason: LlmFinishReason;
  readonly usage: LlmUsage;
}

export type LlmChatChunk = LlmTokenChunk | LlmDoneChunk;

export interface InstalledModel {
  // Ollama 태그 이름 (예: qwen3:8b, bge-m3:latest)
  readonly name: string;
  readonly sizeBytes: number;
  readonly digest: string;
  readonly modifiedAt: string;
}

export interface ModelNotInstalledError {
  readonly kind: 'model_not_installed';
  readonly message: string;
  readonly model: string;
}

export type LlmError = PortError | ModelNotInstalledError;

// chat 스트림 실패 분류. 어댑터는 이 값을 failure 속성으로 담은 Error로 reject한다 (메시지에 응답 본문을 넣지 않는다).
// - connection: 제공자에 연결할 수 없음
// - model_not_installed: 모델이 없음 (Ollama HTTP 404)
// - http_status: 그 밖의 2xx가 아닌 응답
// - invalid_response: 스트림 줄이 JSON/스키마와 다르거나, 너무 길거나, done 없이 끝남
// - stream_error: 스트림 중간에 제공자가 오류를 보냄
export type LlmChatFailure =
  | { readonly kind: 'connection' }
  | { readonly kind: 'model_not_installed'; readonly model: string }
  | { readonly kind: 'http_status'; readonly status: number }
  | { readonly kind: 'invalid_response' }
  | { readonly kind: 'stream_error' };

export interface LlmProvider {
  /**
   * 토큰을 순서대로 내보내고 마지막에 done 청크 하나로 끝난다.
   * 실패 시 반복이 `failure: LlmChatFailure` 속성을 가진 Error로 reject되며,
   * signal이 abort되면 signal.reason으로 reject된다.
   */
  chat(request: LlmChatRequest, signal: AbortSignal): AsyncIterable<LlmChatChunk>;
  listInstalledModels(signal: AbortSignal): Promise<Result<readonly InstalledModel[], LlmError>>;
}
