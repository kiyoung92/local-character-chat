import type {
  InstalledModel,
  LlmChatChunk,
  LlmChatRequest,
  LlmError,
  LlmFinishReason,
  LlmProvider,
  LlmUsage,
} from '@lcc/core';
import { assertNever, err, ok } from '@lcc/shared';
import type { Result } from '@lcc/shared';

import { buildOllamaChatBody } from './ollama-chat.js';
import type { OllamaChatChunk } from './ollama-chat.js';
import type { OllamaClientError, OllamaHttpClient } from './ollama-http-client.js';

// LlmProvider 포트의 Ollama 구현. 요청은 camelCase → snake_case로 바꾸고, 응답 사용량은 ns → ms로 바꾼다.
// 사고(thinking) 청크는 버린다 (M1 프로필은 think:false 또는 미지정).

// done_reason 'length'만 길이 초과로 보고, 그 밖의 값(stop, 미지정 등)은 stop으로 본다
export function toLlmFinishReason(doneReason: string | undefined): LlmFinishReason {
  return doneReason === 'length' ? 'length' : 'stop';
}

function nsToMs(ns: number | undefined): number | null {
  return ns === undefined ? null : Math.round(ns / 1e6);
}

export function toLlmUsage(chunk: OllamaChatChunk): LlmUsage {
  return {
    promptTokens: chunk.prompt_eval_count ?? null,
    promptCachedTokens: chunk.prompt_eval_cached_count ?? null,
    completionTokens: chunk.eval_count ?? 0,
    promptEvalMs: nsToMs(chunk.prompt_eval_duration),
    evalMs: nsToMs(chunk.eval_duration),
    totalMs: nsToMs(chunk.total_duration),
  };
}

function toLlmError(error: OllamaClientError): LlmError {
  switch (error.kind) {
    case 'aborted':
      return { kind: 'aborted', message: error.message };
    case 'timeout':
    case 'connection':
    case 'http_status':
      // 호출자가 건 제한 시간은 어댑터가 알 수 없으므로 timeout도 "도달할 수 없음"으로 본다
      return { kind: 'unavailable', message: error.message };
    case 'invalid_response':
      return { kind: 'invalid_response', message: error.message };
    default:
      return assertNever(error.kind);
  }
}

export class OllamaLlmProvider implements LlmProvider {
  constructor(private readonly client: OllamaHttpClient) {}

  async *chat(request: LlmChatRequest, signal: AbortSignal): AsyncGenerator<LlmChatChunk, void, undefined> {
    for await (const chunk of this.client.chatStream(buildOllamaChatBody(request), signal)) {
      const text = chunk.message?.content ?? '';
      if (text !== '') {
        yield { type: 'token', text };
      }
      if (chunk.done) {
        yield { type: 'done', finishReason: toLlmFinishReason(chunk.done_reason), usage: toLlmUsage(chunk) };
        return;
      }
    }
  }

  async listInstalledModels(signal: AbortSignal): Promise<Result<readonly InstalledModel[], LlmError>> {
    const result = await this.client.listTags(signal);
    if (!result.ok) {
      return err(toLlmError(result.error));
    }
    return ok(
      result.value.map((tag) => ({
        name: tag.name,
        sizeBytes: tag.size,
        digest: tag.digest,
        modifiedAt: tag.modified_at,
      })),
    );
  }
}
