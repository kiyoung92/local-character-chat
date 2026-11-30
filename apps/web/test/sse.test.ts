import { describe, expect, it, vi } from 'vitest';

import { parseSseStream } from '../src/api/sse';
import type { SseMessage } from '../src/api/sse';

// SSE 파서 (AC24, AC30): 청크 경계, 줄 끝(CRLF/CR/LF), 여러 줄 data, 주석, 알 수 없는 필드/이벤트, 중단

const encoder = new TextEncoder();

function streamOfChunks(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index];
      index += 1;
      if (chunk === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
    },
  });
}

// 문자열을 지정한 크기 단위의 바이트 청크로 나눈다 (1이면 바이트 단위)
function chunked(text: string, size: number): readonly Uint8Array[] {
  const bytes = encoder.encode(text);
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += size) {
    chunks.push(bytes.slice(offset, offset + size));
  }
  return chunks;
}

async function collect(chunks: readonly Uint8Array[], signal: AbortSignal = new AbortController().signal): Promise<readonly SseMessage[]> {
  const messages: SseMessage[] = [];
  for await (const message of parseSseStream(streamOfChunks(chunks), signal)) {
    messages.push(message);
  }
  return messages;
}

const sample = (eol: string): string =>
  [
    'event: meta',
    'data: {"a":1}',
    '',
    'id: 0',
    'event: token',
    'data: 안녕 세계 ✨',
    '',
    'id: 1',
    'event: done',
    'data: {"ok":true}',
    '',
    '',
  ].join(eol);

const sampleEvents: readonly SseMessage[] = [
  { event: 'meta', id: null, data: '{"a":1}' },
  { event: 'token', id: '0', data: '안녕 세계 ✨' },
  { event: 'done', id: '1', data: '{"ok":true}' },
];

describe('청크 경계', () => {
  it('한 번에 온 스트림을 이벤트로 나눈다', async () => {
    await expect(collect([encoder.encode(sample('\n'))])).resolves.toEqual(sampleEvents);
  });

  it('바이트 단위로 쪼개져 와도 같은 결과다 (한글/이모지 UTF-8 중간에서 잘려도 깨지지 않는다)', async () => {
    await expect(collect(chunked(sample('\n'), 1))).resolves.toEqual(sampleEvents);
  });

  it.each([2, 3, 5, 7, 16])('%i바이트 청크로 와도 같은 결과다', async (size) => {
    await expect(collect(chunked(sample('\n'), size))).resolves.toEqual(sampleEvents);
  });

  it('빈 청크가 섞여 있어도 건너뛴다', async () => {
    const chunks = [new Uint8Array(0), ...chunked(sample('\n'), 4), new Uint8Array(0)];
    await expect(collect(chunks)).resolves.toEqual(sampleEvents);
  });

  it('본문이 비어 있으면 이벤트가 없다', async () => {
    await expect(collect([])).resolves.toEqual([]);
  });
});

describe('줄 끝 (CRLF / CR / LF)', () => {
  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n'],
    ['CR', '\r'],
  ])('%s 줄 끝을 같은 이벤트로 해석한다 (한 번에 / 바이트 단위)', async (_name, eol) => {
    await expect(collect([encoder.encode(sample(eol))])).resolves.toEqual(sampleEvents);
    await expect(collect(chunked(sample(eol), 1))).resolves.toEqual(sampleEvents);
  });

  it('CRLF가 \\r | \\n 사이에서 잘려도 줄 끝 하나로 본다 (빈 줄이 하나 더 생겨 이벤트가 일찍 끝나지 않는다)', async () => {
    const text = 'event: token\r\ndata: 첫째\r\ndata: 둘째\r\n\r\n';
    const events = await collect(chunked(text, 1));
    expect(events).toEqual([{ event: 'token', id: null, data: '첫째\n둘째' }]);
  });

  it('줄 끝 종류가 섞여 있어도 해석한다', async () => {
    const text = 'event: a\ndata: 1\r\n\r\nevent: b\rdata: 2\r\r';
    await expect(collect([encoder.encode(text)])).resolves.toEqual([
      { event: 'a', id: null, data: '1' },
      { event: 'b', id: null, data: '2' },
    ]);
  });

  it('스트림이 \\r로 끝나면 그 \\r도 줄 끝으로 처리해 마지막 이벤트를 내보낸다', async () => {
    await expect(collect([encoder.encode('data: x\r\r')])).resolves.toEqual([{ event: 'message', id: null, data: 'x' }]);
  });
});

describe('필드 해석', () => {
  it('여러 줄 data는 \\n으로 잇는다', async () => {
    await expect(collect(chunked('event: token\ndata: 첫 줄\ndata: 둘째 줄\ndata:\ndata: 넷째\n\n', 3))).resolves.toEqual([
      { event: 'token', id: null, data: '첫 줄\n둘째 줄\n\n넷째' },
    ]);
  });

  it('event가 없으면 이름은 message이다', async () => {
    await expect(collect([encoder.encode('data: 안녕\n\n')])).resolves.toEqual([{ event: 'message', id: null, data: '안녕' }]);
  });

  it('값 앞의 공백은 하나만 지운다', async () => {
    await expect(collect([encoder.encode('data:  두 칸\n\ndata:붙여씀\n\n')])).resolves.toEqual([
      { event: 'message', id: null, data: ' 두 칸' },
      { event: 'message', id: null, data: '붙여씀' },
    ]);
  });

  it('값의 첫 콜론 뒤만 값이다 (값 안의 콜론은 그대로)', async () => {
    await expect(collect([encoder.encode('data: {"a":"b:c"}\n\n')])).resolves.toEqual([{ event: 'message', id: null, data: '{"a":"b:c"}' }]);
  });

  it('콜론이 없는 data 줄은 빈 data이다 (이벤트는 내보낸다)', async () => {
    await expect(collect([encoder.encode('event: x\ndata\n\n')])).resolves.toEqual([{ event: 'x', id: null, data: '' }]);
  });

  it('id는 이벤트마다 따로 본다 (이전 이벤트의 id를 이어받지 않는다)', async () => {
    await expect(collect([encoder.encode('id: 7\nevent: a\ndata: 1\n\nevent: b\ndata: 2\n\n')])).resolves.toEqual([
      { event: 'a', id: '7', data: '1' },
      { event: 'b', id: null, data: '2' },
    ]);
  });

  it('NUL이 들어 있는 id는 무시한다', async () => {
    await expect(collect([encoder.encode('id: a\u0000b\ndata: 1\n\n')])).resolves.toEqual([{ event: 'message', id: null, data: '1' }]);
  });

  it('data가 없는 이벤트 블록은 내보내지 않는다', async () => {
    await expect(collect([encoder.encode('event: meta\nid: 1\n\n\n\ndata: x\n\n')])).resolves.toEqual([{ event: 'message', id: null, data: 'x' }]);
  });
});

describe('주석과 알 수 없는 필드/이벤트', () => {
  it('콜론으로 시작하는 줄(하트비트 주석)은 무시한다', async () => {
    const text = ': ping\n\nevent: token\n: 중간 주석\ndata: x\n\n: 끝 주석\n\n';
    await expect(collect(chunked(text, 2))).resolves.toEqual([{ event: 'token', id: null, data: 'x' }]);
  });

  it('주석만 있는 스트림은 이벤트가 없다', async () => {
    await expect(collect([encoder.encode(': a\n\n: b\n\n')])).resolves.toEqual([]);
  });

  it('retry와 알 수 없는 필드는 무시한다', async () => {
    await expect(collect([encoder.encode('retry: 3000\nfoo: bar\nevent: token\ndata: x\n\n')])).resolves.toEqual([
      { event: 'token', id: null, data: 'x' },
    ]);
  });

  it('알 수 없는 이벤트 이름도 그대로 돌려준다 (거르는 것은 호출자의 몫이다)', async () => {
    await expect(collect([encoder.encode('event: unknown-kind\ndata: {}\n\n')])).resolves.toEqual([
      { event: 'unknown-kind', id: null, data: '{}' },
    ]);
  });
});

describe('끝나지 않은 이벤트', () => {
  it('빈 줄 없이 끝나는 마지막 이벤트는 버린다', async () => {
    await expect(collect([encoder.encode('event: a\ndata: 1\n\nevent: b\ndata: 2')])).resolves.toEqual([{ event: 'a', id: null, data: '1' }]);
    await expect(collect([encoder.encode('event: a\ndata: 1\n\nevent: b\ndata: 2\n')])).resolves.toEqual([{ event: 'a', id: null, data: '1' }]);
  });
});

describe('중단과 취소', () => {
  it('이미 중단된 signal이면 읽지 않고 signal.reason으로 거부한다', async () => {
    const controller = new AbortController();
    const reason = new Error('이미 중단');
    controller.abort(reason);
    const pull = vi.fn();
    const body = new ReadableStream<Uint8Array>({ pull }, { highWaterMark: 0 });

    await expect(parseSseStream(body, controller.signal).next()).rejects.toBe(reason);
    expect(pull).not.toHaveBeenCalled();
  });

  it('읽는 도중 중단되면 본문 읽기를 취소하고 signal.reason으로 거부한다', async () => {
    const controller = new AbortController();
    const reason = new Error('사용자가 떠남');
    const cancel = vi.fn();
    let source: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        source = streamController;
      },
      cancel,
    });
    const iterator = parseSseStream(body, controller.signal);

    source?.enqueue(encoder.encode('event: a\ndata: 1\n\n'));
    await expect(iterator.next()).resolves.toMatchObject({ value: { event: 'a', data: '1' }, done: false });

    const pending = iterator.next();
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalled();
  });

  it('reason이 없는 중단은 AbortError로 거부한다', async () => {
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start() {
        // 열어 둔 채 아무것도 보내지 않는다
      },
    });
    const iterator = parseSseStream(body, controller.signal);
    const pending = iterator.next();
    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('소비자가 중간에 멈추면(break) 본문 읽기를 취소한다', async () => {
    const cancel = vi.fn();
    let source: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        source = streamController;
      },
      cancel,
    });
    source?.enqueue(encoder.encode('data: 1\n\ndata: 2\n\n'));

    for await (const message of parseSseStream(body, new AbortController().signal)) {
      expect(message.data).toBe('1');
      break;
    }
    expect(cancel).toHaveBeenCalled();
  });

  it('본문 읽기 오류는 그대로 거부한다', async () => {
    const failure = new TypeError('network error');
    let source: ReadableStreamDefaultController<Uint8Array> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        source = streamController;
      },
    });
    const iterator = parseSseStream(body, new AbortController().signal);
    const pending = iterator.next();
    source?.error(failure);

    await expect(pending).rejects.toBe(failure);
  });

  it('정상 종료 뒤에는 중단 리스너가 남지 않는다 (이후 abort가 영향을 주지 않는다)', async () => {
    const controller = new AbortController();
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');
    await collect(chunked(sample('\n'), 8), controller.signal);

    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
  });
});
