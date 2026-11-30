import type { LlmChatRequest } from '@lcc/core';
import { z } from 'zod';

// Ollama POST /api/chat (stream: true) 요청 본문과 NDJSON 응답 스키마.
// 메시지는 구조화된 messages[].content로만 보낸다 (prompt/raw/template/system 필드로 직접 만든 프롬프트 문자열을 보내지 않는다).

// NDJSON 한 줄의 최대 길이 (문자 수). 넘으면 invalid_response로 본다 (메모리 보호)
export const OLLAMA_NDJSON_MAX_LINE_LENGTH = 1024 * 1024;

export interface OllamaChatRequestMessage {
  readonly role: string;
  readonly content: string;
}

export interface OllamaChatRequestOptions {
  readonly num_ctx: number;
  readonly num_predict?: number;
  readonly temperature?: number;
  readonly top_p?: number;
  readonly top_k?: number;
  readonly repeat_penalty?: number;
  readonly seed?: number;
}

export interface OllamaChatRequestBody {
  readonly model: string;
  readonly messages: readonly OllamaChatRequestMessage[];
  readonly stream: true;
  readonly think?: boolean;
  readonly options: OllamaChatRequestOptions;
  readonly format?: Readonly<Record<string, unknown>>;
}

// LlmChatRequest(camelCase) → Ollama 요청 본문(snake_case). 지정되지 않은 옵션은 넣지 않는다 (모델 기본값)
export function buildOllamaChatBody(request: LlmChatRequest): OllamaChatRequestBody {
  const { options } = request;
  return {
    model: request.model,
    messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
    stream: true,
    ...(options.think === undefined ? {} : { think: options.think }),
    options: {
      num_ctx: request.numCtx,
      ...(options.maxTokens === undefined ? {} : { num_predict: options.maxTokens }),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
      ...(options.topP === undefined ? {} : { top_p: options.topP }),
      ...(options.topK === undefined ? {} : { top_k: options.topK }),
      ...(options.repeatPenalty === undefined ? {} : { repeat_penalty: options.repeatPenalty }),
      ...(options.seed === undefined ? {} : { seed: options.seed }),
    },
    ...(request.jsonSchema === undefined ? {} : { format: request.jsonSchema }),
  };
}

// 알 수 없는 필드는 허용한다 (Ollama 업그레이드 대비). thinking은 받기만 하고 버린다
const OllamaChatMessageSchema = z.object({
  role: z.string(),
  content: z.string(),
  thinking: z.string().optional(),
});

const optionalCount = z.number().int().nonnegative().optional();

export const OllamaChatChunkSchema = z.object({
  model: z.string(),
  message: OllamaChatMessageSchema.optional(),
  done: z.boolean(),
  done_reason: z.string().optional(),
  prompt_eval_count: optionalCount,
  prompt_eval_cached_count: optionalCount,
  eval_count: optionalCount,
  // 나노초
  total_duration: optionalCount,
  load_duration: optionalCount,
  prompt_eval_duration: optionalCount,
  eval_duration: optionalCount,
});
export type OllamaChatChunk = z.infer<typeof OllamaChatChunkSchema>;

// 스트림 중간 오류 줄. 메시지 내용은 복사하지 않는다
export const OllamaStreamErrorSchema = z.object({ error: z.string() });

export type OllamaChatLine =
  | { readonly kind: 'chunk'; readonly chunk: OllamaChatChunk }
  | { readonly kind: 'error' }
  | { readonly kind: 'invalid' };

// NDJSON 한 줄을 분류한다 (JSON 오류/스키마 불일치 → invalid, {error} → error)
export function parseOllamaChatLine(line: string): OllamaChatLine {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: 'invalid' };
  }
  if (OllamaStreamErrorSchema.safeParse(value).success) {
    return { kind: 'error' };
  }
  const parsed = OllamaChatChunkSchema.safeParse(value);
  return parsed.success ? { kind: 'chunk', chunk: parsed.data } : { kind: 'invalid' };
}

export class NdjsonLineTooLongError extends Error {
  override readonly name = 'NdjsonLineTooLongError';

  constructor() {
    super('ndjson line exceeds the maximum length');
  }
}

// 바이트 스트림을 '\n' 단위 줄로 나눈다 (빈 줄은 건너뛰고, 끝의 '\r'은 제거한다).
// 멀티바이트 문자가 청크 경계에서 잘려도 TextDecoder stream 모드가 이어 붙인다.
// 반복을 중간에 멈추면(return) 리더를 취소해 연결을 정리한다.
export async function* readNdjsonLines(
  body: ReadableStream<Uint8Array>,
  maxLineLength: number = OLLAMA_NDJSON_MAX_LINE_LENGTH,
): AsyncGenerator<string, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let pending = '';
  let finished = false;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) {
        finished = true;
        pending += decoder.decode();
        break;
      }
      pending += decoder.decode(result.value, { stream: true });
      let newline = pending.indexOf('\n');
      while (newline !== -1) {
        const line = stripCarriageReturn(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        if (line.length > maxLineLength) {
          throw new NdjsonLineTooLongError();
        }
        if (line.trim() !== '') {
          yield line;
        }
        newline = pending.indexOf('\n');
      }
      if (pending.length > maxLineLength) {
        throw new NdjsonLineTooLongError();
      }
    }
    const last = stripCarriageReturn(pending);
    if (last.length > maxLineLength) {
      throw new NdjsonLineTooLongError();
    }
    if (last.trim() !== '') {
      yield last;
    }
  } finally {
    if (!finished) {
      // 남은 본문을 버린다 (취소 실패는 무시: 이미 끊긴 연결일 수 있다)
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}

function stripCarriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}
