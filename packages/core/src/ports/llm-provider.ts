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
  readonly promptTokens: number;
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

export interface LlmProvider {
  // 토큰을 순서대로 내보내고 마지막에 done 청크 하나로 끝난다.
  // 실패 시 반복이 Error로 reject되며, signal이 abort되면 signal.reason으로 reject된다.
  chat(request: LlmChatRequest, signal: AbortSignal): AsyncIterable<LlmChatChunk>;
  listInstalledModels(signal: AbortSignal): Promise<Result<readonly InstalledModel[], LlmError>>;
}
