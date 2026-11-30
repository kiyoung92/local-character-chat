import type { BufferedEvent } from '@lcc/core';
import {
  assertNever,
  GenerationBlockedEventSchema,
  GenerationDoneEventSchema,
  GenerationErrorCodeSchema,
  GenerationErrorEventSchema,
  GenerationMetaEventSchema,
  GenerationTokenEventSchema,
} from '@lcc/shared';
import type { GenerationMetaEvent, GenerationStreamEventName } from '@lcc/shared';

// SSE 프레임 형식. data는 한 줄 JSON이다 (JSON.stringify는 개행을 \n으로 이스케이프한다).
// id: = 버퍼 offset (I7의 Last-Event-ID 재개용으로 예약). meta 이벤트에는 id가 없다.

export const SSE_HEARTBEAT_FRAME = ': ping\n\n';

export const SSE_RESPONSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-cache, no-transform',
  // 프록시 버퍼링 방지 (nginx 계열 관례 헤더. Vite 프록시는 압축/버퍼링 없이 그대로 넘긴다)
  'x-accel-buffering': 'no',
} as const;

export function formatSseEvent(event: GenerationStreamEventName, data: unknown, id?: number): string {
  const idLine = id === undefined ? '' : `id: ${String(id)}\n`;
  return `${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// 연결마다 첫 프레임
export function formatMetaFrame(meta: GenerationMetaEvent): string {
  return formatSseEvent('meta', GenerationMetaEventSchema.parse(meta));
}

const INTERNAL_ERROR_CODE = 'internal';

// 버퍼 이벤트 → SSE 프레임. 내보내기 전에 공유 스키마로 검증한다 (계약 위반은 서버 버그라 throw)
export function formatBufferedEvent(event: BufferedEvent): string {
  switch (event.type) {
    case 'token':
      return formatSseEvent('token', GenerationTokenEventSchema.parse({ text: event.text }), event.offset);
    case 'done':
      return formatSseEvent(
        'done',
        GenerationDoneEventSchema.parse({
          finishReason: event.finishReason,
          promptTokens: event.usage?.promptTokens ?? null,
          completionTokens: event.usage?.completionTokens ?? 0,
        }),
        event.offset,
      );
    case 'error': {
      // 포트의 code는 문자열이므로 알 수 없는 값은 internal로 내보낸다
      const code = GenerationErrorCodeSchema.safeParse(event.code);
      return formatSseEvent(
        'error',
        GenerationErrorEventSchema.parse({ code: code.success ? code.data : INTERNAL_ERROR_CODE, message: event.message }),
        event.offset,
      );
    }
    case 'blocked':
      return formatSseEvent('blocked', GenerationBlockedEventSchema.parse({ reason: event.reason }), event.offset);
    default:
      return assertNever(event);
  }
}

// node:http ServerResponse 중 쓰기에 필요한 부분 (테스트 대역을 쉽게 만들기 위한 최소 형태)
export interface SseWritable {
  readonly writableEnded: boolean;
  readonly destroyed: boolean;
  write(chunk: string): boolean;
  once(event: 'drain' | 'close', listener: () => void): unknown;
  removeListener(event: 'drain' | 'close', listener: () => void): unknown;
}

// write가 false(버퍼 가득)면 drain 또는 close까지 기다린다. 이미 닫혔으면 쓰지 않는다
export async function writeWithBackpressure(target: SseWritable, chunk: string): Promise<void> {
  if (target.writableEnded || target.destroyed) {
    return;
  }
  if (target.write(chunk)) {
    return;
  }
  await new Promise<void>((resolve) => {
    const done = (): void => {
      target.removeListener('drain', done);
      target.removeListener('close', done);
      resolve();
    };
    target.once('drain', done);
    target.once('close', done);
  });
}
