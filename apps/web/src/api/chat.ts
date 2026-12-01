import { GENERATION_STREAM_EVENTS, GenerationStreamEventSchema, SendMessageResponseSchema } from '@lcc/shared';
import type { GenerationId, GenerationStreamEvent, SendMessageRequest, SendMessageResponse, SessionId } from '@lcc/shared';

import { ApiClientError, openEventStream, sendJson } from './client';
import { parseSseStream } from './sse';
import type { SseMessage } from './sse';

// 채팅 전송(POST /api/sessions/:id/messages)과 생성 스트림(GET /api/generations/:id/stream) 클라이언트.
// 스트림은 EventSource 대신 fetch 스트리밍 + 손으로 쓴 SSE 파서를 쓴다
// (HTTP 상태를 알 수 있고, 자동 재연결/Last-Event-ID가 없으며, 이벤트마다 zod로 검증한다).

export const IDEMPOTENCY_KEY_HEADER_NAME = 'Idempotency-Key';

export function sessionMessagesPath(sessionId: SessionId): string {
  return `/api/sessions/${encodeURIComponent(sessionId)}/messages`;
}

export function generationStreamPath(generationId: GenerationId): string {
  return `/api/generations/${encodeURIComponent(generationId)}/stream`;
}

// 202(새 생성)와 200(같은 키의 재전송) 모두 같은 본문이다
export function sendMessage(sessionId: SessionId, content: string, idempotencyKey: string, signal?: AbortSignal): Promise<SendMessageResponse> {
  const body: SendMessageRequest = { content };
  return sendJson(sessionMessagesPath(sessionId), SendMessageResponseSchema, {
    method: 'POST',
    body,
    headers: { [IDEMPOTENCY_KEY_HEADER_NAME]: idempotencyKey },
    ...(signal === undefined ? {} : { signal }),
  });
}

const KNOWN_EVENTS = new Set<string>(GENERATION_STREAM_EVENTS);

// SSE id는 10진 정수 문자열이다. 형식이 다르면 문자열 그대로 두어 스키마 검증에서 걸리게 한다
function eventId(id: string | null): { readonly id?: number | string } {
  if (id === null) {
    return {};
  }
  return /^[0-9]{1,15}$/.test(id) ? { id: Number(id) } : { id };
}

function schemaError(path: string, message: string, cause?: unknown): ApiClientError {
  return new ApiClientError({ kind: 'schema', message: `Stream from ${path} ${message}`, cause });
}

function parseEvent(path: string, message: SseMessage): GenerationStreamEvent {
  let data: unknown;
  try {
    data = JSON.parse(message.data);
  } catch (cause) {
    throw schemaError(path, `sent invalid JSON in a ${message.event} event`, cause);
  }
  const parsed = GenerationStreamEventSchema.safeParse({ event: message.event, data, ...eventId(message.id) });
  if (!parsed.success) {
    throw schemaError(path, `sent a ${message.event} event that does not match the expected schema`, parsed.error);
  }
  return parsed.data;
}

// 생성 스트림을 열어 검증된 이벤트를 차례로 돌려준다.
// - 2xx가 아니면 ApiClientError(http, 예: 404 GENERATION_NOT_FOUND)를 던진다
// - 알 수 없는 이벤트 이름은 건너뛰고, 알려진 이벤트의 데이터가 스키마와 다르면 schema 오류를 던진다
// - 읽는 중 연결이 끊기면 network 오류를 던진다. signal 중단은 signal.reason 그대로 전달한다
export async function* openGenerationStream(generationId: GenerationId, signal: AbortSignal): AsyncGenerator<GenerationStreamEvent, void, undefined> {
  const path = generationStreamPath(generationId);
  const body = await openEventStream(path, signal);
  try {
    for await (const message of parseSseStream(body, signal)) {
      if (KNOWN_EVENTS.has(message.event)) {
        yield parseEvent(path, message);
      }
    }
  } catch (cause) {
    if (signal.aborted || cause instanceof ApiClientError) {
      throw cause;
    }
    throw new ApiClientError({ kind: 'network', message: `Stream from ${path} was interrupted`, cause });
  }
}
