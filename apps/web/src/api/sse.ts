// 손으로 쓴 SSE(text/event-stream) 파서. fetch 응답 본문을 읽어 이벤트 단위로 돌려준다.
// WHATWG HTML 명세의 이벤트 스트림 해석 규칙을 따른다:
// - 줄 끝은 CRLF, LF, CR 모두 허용한다 (청크 경계에서 잘린 CRLF도 한 줄 끝으로 본다)
// - ':'로 시작하는 줄은 주석이다 (하트비트 `: ping`)
// - 'event', 'data', 'id' 외의 필드(retry 포함)는 무시한다. 값 앞의 공백 하나는 지운다
// - 여러 'data' 줄은 '\n'으로 잇는다. 빈 줄에서 이벤트를 내보내며 data가 없으면 내보내지 않는다
// - 스트림이 빈 줄 없이 끝나면 마지막의 미완성 이벤트는 버린다
// 명세와 다른 점: id는 이벤트마다 따로 본다 (이전 이벤트의 id를 이어받지 않는다). I6는 Last-Event-ID를 쓰지 않는다.

export interface SseMessage {
  // 'event' 필드 (없으면 'message')
  readonly event: string;
  // 이 이벤트 블록의 'id' 필드 (없으면 null)
  readonly id: string | null;
  readonly data: string;
}

const DEFAULT_EVENT = 'message';

interface PendingEvent {
  event: string;
  id: string | null;
  dataLines: string[];
}

function emptyEvent(): PendingEvent {
  return { event: '', id: null, dataLines: [] };
}

// 한 줄을 해석해 pending에 반영한다. 빈 줄이면 완성된 이벤트를 돌려준다.
function applyLine(line: string, pending: PendingEvent): SseMessage | undefined {
  if (line === '') {
    if (pending.dataLines.length === 0) {
      return undefined;
    }
    return { event: pending.event === '' ? DEFAULT_EVENT : pending.event, id: pending.id, data: pending.dataLines.join('\n') };
  }
  if (line.startsWith(':')) {
    return undefined;
  }
  const colon = line.indexOf(':');
  const field = colon === -1 ? line : line.slice(0, colon);
  const rawValue = colon === -1 ? '' : line.slice(colon + 1);
  const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;
  switch (field) {
    case 'event':
      pending.event = value;
      break;
    case 'data':
      pending.dataLines.push(value);
      break;
    case 'id':
      // 명세: NUL이 들어 있는 id는 무시한다
      if (!value.includes('\u0000')) {
        pending.id = value;
      }
      break;
    default:
      break;
  }
  return undefined;
}

// 버퍼에서 완성된 줄을 꺼낸다. final이 아니면 끝의 '\r'은 다음 청크의 '\n'을 기다린다.
function takeLines(buffer: string, final: boolean): { readonly lines: readonly string[]; readonly rest: string } {
  const lines: string[] = [];
  let rest = buffer;
  for (;;) {
    const match = /[\r\n]/.exec(rest);
    if (match === null) {
      break;
    }
    const index = match.index;
    if (rest[index] === '\r') {
      if (index === rest.length - 1 && !final) {
        break;
      }
      lines.push(rest.slice(0, index));
      rest = rest.slice(index + (rest[index + 1] === '\n' ? 2 : 1));
    } else {
      lines.push(rest.slice(0, index));
      rest = rest.slice(index + 1);
    }
  }
  return { lines, rest };
}

// 비동기 경계 뒤에 다시 읽기 위한 함수 (타입 좁히기가 이전 검사 결과를 이어받지 않게 한다)
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

// body를 끝까지 읽으며 이벤트를 하나씩 돌려준다. signal이 중단되면 읽기를 취소하고 signal.reason으로 거부한다.
// 소비자가 중간에 멈추면(break/return) 본문 읽기를 취소한다.
export async function* parseSseStream(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<SseMessage, void, undefined> {
  if (signal.aborted) {
    throw abortReason(signal);
  }
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  const onAbort = (): void => {
    reader.cancel(abortReason(signal)).catch(() => undefined);
  };
  signal.addEventListener('abort', onAbort, { once: true });

  let buffer = '';
  let pending = emptyEvent();
  let finished = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (isAborted(signal)) {
        throw abortReason(signal);
      }
      const final = chunk.done;
      buffer += final ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      const { lines, rest } = takeLines(buffer, final);
      buffer = rest;
      for (const line of lines) {
        const message = applyLine(line, pending);
        if (line === '') {
          pending = emptyEvent();
        }
        if (message !== undefined) {
          yield message;
        }
      }
      if (final) {
        finished = true;
        return;
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!finished) {
      reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}
