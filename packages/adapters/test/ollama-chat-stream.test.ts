import { createServer } from 'node:net';

import { ModelProfileIdSchema } from '@lcc/shared';
import { OllamaStub } from '@lcc/testing';
import type { OllamaStubChatOptions, OllamaStubMode } from '@lcc/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { LlmChatError, OllamaHttpClient, buildOllamaChatBody, llmChatFailureOf } from '../src/index.js';
import type { FetchLike, FetchLikeInit, OllamaChatChunk } from '../src/index.js';

// OllamaHttpClient.chatStream: NDJSON 파싱과 오류 매핑 (AC13), 요청 형태 (AC9, AC20), abort (AC15 계약)

const BODY = buildOllamaChatBody({
  profileId: ModelProfileIdSchema.parse('qwen3-8b'),
  model: 'qwen3:8b',
  messages: [{ role: 'user', content: 'Hello' }],
  numCtx: 8192,
  options: { maxTokens: 50 },
});

const stubs: OllamaStub[] = [];

async function startStub(mode: OllamaStubMode, chat?: OllamaStubChatOptions): Promise<OllamaStub> {
  const stub = await OllamaStub.start({ mode, ...(chat === undefined ? {} : { chat }) });
  stubs.push(stub);
  return stub;
}

afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
});

async function collect(client: OllamaHttpClient, signal: AbortSignal = AbortSignal.timeout(5000)): Promise<OllamaChatChunk[]> {
  const chunks: OllamaChatChunk[] = [];
  for await (const chunk of client.chatStream(BODY, signal)) {
    chunks.push(chunk);
  }
  return chunks;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '';
}

function expectNoPromptFields(body: unknown): void {
  expect(typeof body === 'object' && body !== null).toBe(true);
  const keys = typeof body === 'object' && body !== null ? Object.keys(body) : [];
  for (const key of ['prompt', 'raw', 'template', 'system', 'keep_alive']) {
    expect(keys, key).not.toContain(key);
  }
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return llmChatFailureOf(error) ?? error;
  }
  throw new Error('expected rejection');
}

function ndjsonFetch(status: number, body: string | ReadableStream<Uint8Array> | null, onCall?: (url: string, init: FetchLikeInit) => void): FetchLike {
  return (url, init) => {
    onCall?.(url, init);
    return Promise.resolve(new Response(body, { status, headers: { 'content-type': 'application/x-ndjson' } }));
  };
}

const TOKEN = (content: string): string =>
  `${JSON.stringify({ model: 'm', message: { role: 'assistant', content }, done: false })}\n`;
const DONE = `${JSON.stringify({ model: 'm', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 2 })}\n`;

async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  return port;
}

describe('chatStream (OllamaStub)', () => {
  it('chat-ok: 토큰 줄들과 done 줄을 순서대로 내보내고 done에서 끝난다', async () => {
    const stub = await startStub('chat-ok', { tokens: ['가', '나'], promptEvalCount: 40, promptEvalCachedCount: 8, evalCount: 2 });

    const chunks = await collect(new OllamaHttpClient(stub.url));

    expect(chunks.map((chunk) => chunk.message?.content)).toEqual(['가', '나', '']);
    expect(chunks.map((chunk) => chunk.done)).toEqual([false, false, true]);
    expect(chunks.at(-1)).toMatchObject({ done_reason: 'stop', prompt_eval_count: 40, prompt_eval_cached_count: 8, eval_count: 2 });
  });

  it('요청: POST /api/chat, JSON 본문, 구조화된 messages만 보내고 prompt 계열 필드가 없다 (AC20)', async () => {
    const stub = await startStub('chat-ok');

    await collect(new OllamaHttpClient(stub.url));

    expect(stub.requests).toEqual([{ method: 'POST', path: '/api/chat' }]);
    expect(stub.chatBodies).toEqual([JSON.parse(JSON.stringify(BODY))]);
    const sent = stub.chatBodies[0];
    expect(sent).toMatchObject({ stream: true, messages: [{ role: 'user', content: 'Hello' }], options: { num_ctx: 8192, num_predict: 50 } });
    expectNoPromptFields(sent);
  });

  it('fetch에 content-type과 accept 헤더와 POST 메서드를 넘긴다', async () => {
    let seen: FetchLikeInit | undefined;
    const client = new OllamaHttpClient('http://ollama.example', ndjsonFetch(200, TOKEN('a') + DONE, (_url, init) => {
      seen = init;
    }));

    await collect(client);

    expect(seen?.method).toBe('POST');
    expect(seen?.headers).toEqual({ 'content-type': 'application/json', accept: 'application/x-ndjson' });
    expect(seen?.body).toBe(JSON.stringify(BODY));
  });

  it('chat-missing-model: HTTP 404 → model_not_installed(모델 태그 포함), 본문 텍스트는 오류에 싣지 않는다', async () => {
    const stub = await startStub('chat-missing-model');

    const failure = await failureOf(collect(new OllamaHttpClient(stub.url)));

    expect(failure).toEqual({ kind: 'model_not_installed', model: 'qwen3:8b' });
    const error = await collect(new OllamaHttpClient(stub.url)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LlmChatError);
    expect(messageOf(error)).toBe('ollama model is not installed');
    expect(JSON.stringify(failure)).not.toContain('pulling');
  });

  it('404 판정은 본문과 무관하다 (본문이 비어 있어도 model_not_installed)', async () => {
    const client = new OllamaHttpClient('http://ollama.example', ndjsonFetch(404, null));

    expect(await failureOf(collect(client))).toEqual({ kind: 'model_not_installed', model: 'qwen3:8b' });
  });

  it.each([400, 500, 503])('HTTP %i → http_status (상태만, 본문은 싣지 않는다)', async (status) => {
    const client = new OllamaHttpClient('http://ollama.example', ndjsonFetch(status, '{"error":"example-body-text"}'));

    const failure = await failureOf(collect(client));

    expect(failure).toEqual({ kind: 'http_status', status });
    const error = await collect(client).catch((caught: unknown) => caught);
    expect(messageOf(error)).not.toContain('example-body-text');
  });

  it('chat-error-midstream: {"error"} 줄 → stream_error (메시지를 복사하지 않는다)', async () => {
    const stub = await startStub('chat-error-midstream');
    const client = new OllamaHttpClient(stub.url);

    expect(await failureOf(collect(client))).toEqual({ kind: 'stream_error' });
    const error = await collect(client).catch((caught: unknown) => caught);
    expect(messageOf(error)).toBe('ollama stream reported an error');
    expect(messageOf(error)).not.toContain('stub stream failure');
  });

  it('chat-error-midstream: 오류 전에 받은 토큰은 먼저 내보낸다', async () => {
    const stub = await startStub('chat-error-midstream', { tokens: ['가'] });
    const received: string[] = [];

    const consume = async (): Promise<void> => {
      for await (const chunk of new OllamaHttpClient(stub.url).chatStream(BODY, AbortSignal.timeout(5000))) {
        received.push(chunk.message?.content ?? '');
      }
    };

    await expect(consume()).rejects.toBeInstanceOf(LlmChatError);
    expect(received).toEqual(['가']);
  });

  it('chat-invalid-line: JSON이 아닌 줄 → invalid_response', async () => {
    const stub = await startStub('chat-invalid-line');

    expect(await failureOf(collect(new OllamaHttpClient(stub.url)))).toEqual({ kind: 'invalid_response' });
  });

  it('chat-no-done: done 없이 끝나면 invalid_response', async () => {
    const stub = await startStub('chat-no-done');

    expect(await failureOf(collect(new OllamaHttpClient(stub.url)))).toEqual({ kind: 'invalid_response' });
  });

  it('연결할 수 없으면 connection', async () => {
    const port = await closedPort();

    expect(await failureOf(collect(new OllamaHttpClient(`http://127.0.0.1:${String(port)}`)))).toEqual({ kind: 'connection' });
  });

  it('chat-hang: 호출자가 건 제한 시간이 만료되면 signal.reason(TimeoutError)로 reject된다', async () => {
    const stub = await startStub('chat-hang');

    const error = await collect(new OllamaHttpClient(stub.url), AbortSignal.timeout(150)).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: 'TimeoutError' });
    expect(error).not.toBeInstanceOf(LlmChatError);
  });

  it('chat-stall: 스트림 도중 abort하면 signal.reason으로 reject된다', async () => {
    const stub = await startStub('chat-stall', { tokens: ['a'] });
    const controller = new AbortController();
    const reason = new Error('example abort reason');
    const received: string[] = [];

    const consume = async (): Promise<void> => {
      for await (const chunk of new OllamaHttpClient(stub.url).chatStream(BODY, controller.signal)) {
        received.push(chunk.message?.content ?? '');
        controller.abort(reason);
      }
    };

    await expect(consume()).rejects.toBe(reason);
    expect(received).toEqual(['a']);
  });

  it('이미 abort된 signal이면 연결 실패(connection)가 아니라 signal.reason을 던진다', async () => {
    const stub = await startStub('chat-ok');
    const controller = new AbortController();
    controller.abort(new Error('already aborted'));

    await expect(collect(new OllamaHttpClient(stub.url), controller.signal)).rejects.toThrow('already aborted');
  });

  it('줄 사이 지연이 있어도 순서대로 받는다', async () => {
    const stub = await startStub('chat-ok', { tokens: ['a', 'b', 'c'], lineDelayMs: 15 });

    const chunks = await collect(new OllamaHttpClient(stub.url));

    expect(chunks.map((chunk) => chunk.message?.content).join('')).toBe('abc');
  });
});

describe('chatStream (fetch 대체)', () => {
  it('청크 경계가 JSON 중간에 있어도 줄을 복원한다', async () => {
    const text = TOKEN('가') + TOKEN('나') + DONE;
    const encoder = new TextEncoder();
    const bytes = encoder.encode(text);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < bytes.length; index += 7) {
          controller.enqueue(bytes.slice(index, index + 7));
        }
        controller.close();
      },
    });

    const chunks = await collect(new OllamaHttpClient('http://ollama.example', ndjsonFetch(200, body)));

    expect(chunks.map((chunk) => chunk.message?.content)).toEqual(['가', '나', '']);
  });

  it('빈 줄과 CRLF를 허용한다', async () => {
    const text = `\n${TOKEN('a').replace('\n', '\r\n')}\n${DONE}`;

    const chunks = await collect(new OllamaHttpClient('http://ollama.example', ndjsonFetch(200, text)));

    expect(chunks).toHaveLength(2);
  });

  it('스키마에 없는 필드(thinking 포함)가 있어도 받는다', async () => {
    const line = `${JSON.stringify({ model: 'm', message: { role: 'assistant', content: 'x', thinking: 'example' }, done: false, extra: 1 })}\n`;

    const chunks = await collect(new OllamaHttpClient('http://ollama.example', ndjsonFetch(200, line + DONE)));

    expect(chunks[0]?.message?.content).toBe('x');
  });

  it('done 줄 뒤의 데이터는 읽지 않는다', async () => {
    const chunks = await collect(new OllamaHttpClient('http://ollama.example', ndjsonFetch(200, `${TOKEN('a')}${DONE}not json at all\n`)));

    expect(chunks).toHaveLength(2);
  });

  it('1 MiB를 넘는 줄은 invalid_response', async () => {
    const huge = 'x'.repeat(1024 * 1024 + 10);

    const failure = await failureOf(collect(new OllamaHttpClient('http://ollama.example', ndjsonFetch(200, `${huge}\n`))));

    expect(failure).toEqual({ kind: 'invalid_response' });
  });

  it('본문이 null이면 invalid_response', async () => {
    // body가 null인 정상 응답
    const fetchImpl: FetchLike = () => Promise.resolve(new Response(null, { status: 200 }));

    expect(await failureOf(collect(new OllamaHttpClient('http://ollama.example', fetchImpl)))).toEqual({ kind: 'invalid_response' });
  });

  it('본문을 읽다 연결이 끊기면 connection', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(TOKEN('a')));
        controller.error(new Error('socket reset'));
      },
    });

    const failure = await failureOf(collect(new OllamaHttpClient('http://ollama.example', ndjsonFetch(200, body))));

    expect(failure).toEqual({ kind: 'connection' });
  });

  it('fetch가 reject되면 connection이고 원래 오류 메시지를 싣지 않는다', async () => {
    const fetchImpl: FetchLike = () => Promise.reject(new Error('connect ECONNREFUSED example-secret-value'));
    const client = new OllamaHttpClient('http://ollama.example', fetchImpl);

    const error = await collect(client).catch((caught: unknown) => caught);

    expect(llmChatFailureOf(error)).toEqual({ kind: 'connection' });
    expect(messageOf(error)).toBe('cannot connect to ollama');
  });

  it('baseUrl 끝 슬래시를 정리해 /api/chat으로 보낸다', async () => {
    const urls: string[] = [];
    const client = new OllamaHttpClient('http://ollama.example:11434//', ndjsonFetch(200, TOKEN('a') + DONE, (url) => urls.push(url)));

    await collect(client);

    expect(urls).toEqual(['http://ollama.example:11434/api/chat']);
  });
});
