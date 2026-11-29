import { err, ok } from '@lcc/shared';
import type { Result } from '@lcc/shared';
import { z } from 'zod';

// Ollama HTTP API 최소 클라이언트 (/api/version, /api/tags). 응답은 모두 zod로 검증한다.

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

export type FetchLike = (input: string, init: { readonly signal: AbortSignal }) => Promise<Response>;

// 태그가 없는 모델 이름에 ':latest'를 붙인다 (예: bge-m3 -> bge-m3:latest, hf.co/a/b -> hf.co/a/b:latest)
export function normalizeModelTag(name: string): string {
  const trimmed = name.trim();
  const lastSegment = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  return lastSegment.includes(':') ? trimmed : `${trimmed}:latest`;
}

function isTimeoutReason(reason: unknown): boolean {
  return reason instanceof Error && reason.name === 'TimeoutError';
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
      // 연결을 재사용할 수 있도록 본문을 버린다
      await response.body?.cancel().catch(() => undefined);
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
