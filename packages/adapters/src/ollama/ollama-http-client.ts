import { err, ok } from '@lcc/shared';
import type { Result } from '@lcc/shared';
import { z } from 'zod';

import { LlmChatError } from './llm-chat-error.js';
import { NdjsonLineTooLongError, parseOllamaChatLine, readNdjsonLines } from './ollama-chat.js';
import type { OllamaChatChunk, OllamaChatRequestBody } from './ollama-chat.js';

// Ollama HTTP API 최소 클라이언트 (/api/version, /api/tags, /api/chat 스트리밍). 응답은 모두 zod로 검증한다.

export const OllamaVersionResponseSchema = z.object({
  version: z.string().min(1),
});
export type OllamaVersionResponse = z.infer<typeof OllamaVersionResponseSchema>;

export const OllamaTagSchema = z.object({
  name: z.string().min(1),
  model: z.string().min(1),
  size: z.number().nonnegative(),
  digest: z.string(),
  modified_at: z.string(),
});
export type OllamaTag = z.infer<typeof OllamaTagSchema>;

export const OllamaTagsResponseSchema = z.object({
  models: z.array(OllamaTagSchema),
});

export type OllamaClientErrorKind = 'timeout' | 'aborted' | 'connection' | 'http_status' | 'invalid_response';

export interface OllamaClientError {
  readonly kind: OllamaClientErrorKind;
  // 짧고 정제된 메시지 (URL 자격 증명/응답 본문을 포함하지 않는다)
  readonly message: string;
  readonly status?: number;
}

export interface FetchLikeInit {
  readonly signal: AbortSignal;
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export type FetchLike = (input: string, init: FetchLikeInit) => Promise<Response>;

// 태그가 없는 모델 이름에 ':latest'를 붙인다 (예: bge-m3 -> bge-m3:latest, hf.co/a/b -> hf.co/a/b:latest)
export function normalizeModelTag(name: string): string {
  const trimmed = name.trim();
  const lastSegment = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  return lastSegment.includes(':') ? trimmed : `${trimmed}:latest`;
}

function isTimeoutReason(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'TimeoutError';
}

// abort 사유를 Error로 정규화한다 (LlmProvider 계약: abort 시 signal.reason으로 reject)
export function abortReasonError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error ? reason : new DOMException('The operation was aborted.', 'AbortError');
}

async function discardBody(response: Response): Promise<void> {
  // 연결을 재사용할 수 있도록 본문을 버린다 (본문 내용은 읽지 않는다)
  await response.body?.cancel().catch(() => undefined);
}

export class OllamaHttpClient {
  private readonly baseUrl: string;

  constructor(
    baseUrl: string,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  getVersion(signal: AbortSignal): Promise<Result<OllamaVersionResponse, OllamaClientError>> {
    return this.getJson('/api/version', OllamaVersionResponseSchema, signal);
  }

  async listTags(signal: AbortSignal): Promise<Result<readonly OllamaTag[], OllamaClientError>> {
    const result = await this.getJson('/api/tags', OllamaTagsResponseSchema, signal);
    return result.ok ? ok(result.value.models) : result;
  }

  /**
   * POST /api/chat (stream: true). NDJSON 줄을 zod로 검증해 done:true 줄까지 내보낸다.
   * 실패는 LlmChatError(failure)로 throw한다. signal이 abort되면 signal.reason을 throw한다.
   * - 스트림 전 HTTP 404 → model_not_installed (본문은 읽지 않는다), 그 밖의 2xx 아님 → http_status
   * - fetch 실패/본문 읽기 실패 → connection, {error} 줄 → stream_error
   * - JSON/스키마 불일치, 너무 긴 줄, done 없이 끝남 → invalid_response
   */
  async *chatStream(body: OllamaChatRequestBody, signal: AbortSignal): AsyncGenerator<OllamaChatChunk, void, undefined> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
        signal,
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
        body: JSON.stringify(body),
      });
    } catch {
      throw signal.aborted ? abortReasonError(signal) : new LlmChatError({ kind: 'connection' });
    }
    if (response.status === 404) {
      await discardBody(response);
      throw new LlmChatError({ kind: 'model_not_installed', model: body.model });
    }
    if (!response.ok) {
      await discardBody(response);
      throw new LlmChatError({ kind: 'http_status', status: response.status });
    }
    if (response.body === null) {
      throw new LlmChatError({ kind: 'invalid_response' });
    }

    try {
      for await (const line of readNdjsonLines(response.body)) {
        const parsed = parseOllamaChatLine(line);
        if (parsed.kind === 'error') {
          throw new LlmChatError({ kind: 'stream_error' });
        }
        if (parsed.kind === 'invalid') {
          throw new LlmChatError({ kind: 'invalid_response' });
        }
        yield parsed.chunk;
        if (parsed.chunk.done) {
          // done 줄 뒤는 읽지 않는다 (return이 리더를 취소한다)
          return;
        }
      }
    } catch (error: unknown) {
      if (signal.aborted) {
        throw abortReasonError(signal);
      }
      if (error instanceof LlmChatError) {
        throw error;
      }
      if (error instanceof NdjsonLineTooLongError) {
        throw new LlmChatError({ kind: 'invalid_response' });
      }
      // 본문 읽기 중 연결이 끊김 등
      throw new LlmChatError({ kind: 'connection' });
    }
    if (signal.aborted) {
      throw abortReasonError(signal);
    }
    // done:true 없이 스트림이 끝남
    throw new LlmChatError({ kind: 'invalid_response' });
  }

  private async getJson<TSchema extends z.ZodType>(
    pathname: string,
    schema: TSchema,
    signal: AbortSignal,
  ): Promise<Result<z.output<TSchema>, OllamaClientError>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${pathname}`, { signal });
    } catch (error: unknown) {
      return err(this.toRequestError(error, signal));
    }

    if (!response.ok) {
      await discardBody(response);
      return err({
        kind: 'http_status',
        status: response.status,
        message: `ollama ${pathname} responded with HTTP ${String(response.status)}`,
      });
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch (error: unknown) {
      if (signal.aborted) {
        return err(this.toRequestError(error, signal));
      }
      return err({ kind: 'invalid_response', message: `ollama ${pathname} returned a non-JSON body` });
    }

    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return err({ kind: 'invalid_response', message: `ollama ${pathname} returned an unexpected response shape` });
    }
    return ok(parsed.data);
  }

  private toRequestError(error: unknown, signal: AbortSignal): OllamaClientError {
    if (signal.aborted) {
      const reason: unknown = signal.reason;
      return isTimeoutReason(reason)
        ? { kind: 'timeout', message: 'ollama request timed out' }
        : { kind: 'aborted', message: 'ollama request aborted' };
    }
    if (isTimeoutReason(error)) {
      return { kind: 'timeout', message: 'ollama request timed out' };
    }
    return { kind: 'connection', message: 'cannot connect to ollama' };
  }
}
