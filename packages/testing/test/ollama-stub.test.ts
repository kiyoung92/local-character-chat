import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_STUB_INSTALLED_MODELS, OllamaStub } from '../src/index.js';
import type { OllamaStubChatOptions, OllamaStubMode } from '../src/index.js';

const stubs: OllamaStub[] = [];

async function startStub(mode: OllamaStubMode = 'ok', chat?: OllamaStubChatOptions): Promise<OllamaStub> {
  const stub = await OllamaStub.start({ mode, ...(chat === undefined ? {} : { chat }) });
  stubs.push(stub);
  return stub;
}

// /api/tags 응답에서 모델 이름만 안전하게 꺼낸다
async function readModelNames(response: Response): Promise<string[]> {
  const body: unknown = await response.json();
  if (typeof body !== 'object' || body === null || !('models' in body) || !Array.isArray(body.models)) {
    throw new Error('unexpected /api/tags body');
  }
  const models: unknown[] = body.models;
  return models.map((model) => {
    if (typeof model !== 'object' || model === null || !('name' in model) || typeof model.name !== 'string') {
      throw new Error('unexpected model entry');
    }
    return model.name;
  });
}

afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
});

describe('OllamaStub', () => {
  it('ok 모드에서 /api/version과 /api/tags를 정상 응답한다', async () => {
    const stub = await startStub();

    const version = await fetch(`${stub.url}/api/version`);
    const tags = await fetch(`${stub.url}/api/tags`);

    expect(version.status).toBe(200);
    expect(await version.json()).toEqual({ version: '0.0.0-stub' });
    expect(tags.status).toBe(200);
    expect(await readModelNames(tags)).toEqual([...DEFAULT_STUB_INSTALLED_MODELS]);
  });

  it('임의의 포트에서 시작하고 요청을 기록한다', async () => {
    const first = await startStub();
    const second = await startStub();

    await fetch(`${first.url}/api/tags`);

    expect(first.port).not.toBe(second.port);
    expect(first.requests).toEqual([{ method: 'GET', path: '/api/tags' }]);
    expect(second.requests).toEqual([]);
  });

  it('setInstalledModels로 ok 모드의 모델 목록을 바꾼다', async () => {
    const stub = await startStub();
    stub.setInstalledModels(['only:one']);

    expect(await readModelNames(await fetch(`${stub.url}/api/tags`))).toEqual(['only:one']);
  });

  it('missing-model 모드는 200이지만 설치된 기본 모델이 없다', async () => {
    const stub = await startStub('missing-model');

    const response = await fetch(`${stub.url}/api/tags`);
    const names = await readModelNames(response);

    expect(response.status).toBe(200);
    for (const name of DEFAULT_STUB_INSTALLED_MODELS) {
      expect(names).not.toContain(name);
    }
  });

  it('http-500 모드는 모든 엔드포인트가 500이다', async () => {
    const stub = await startStub('http-500');

    expect((await fetch(`${stub.url}/api/version`)).status).toBe(500);
    expect((await fetch(`${stub.url}/api/tags`)).status).toBe(500);
  });

  it('invalid-json 모드는 200이지만 JSON 파싱에 실패한다', async () => {
    const stub = await startStub('invalid-json');

    const response = await fetch(`${stub.url}/api/tags`);

    expect(response.status).toBe(200);
    await expect(response.json()).rejects.toBeInstanceOf(SyntaxError);
  });

  it('hang 모드는 응답하지 않으며 타임아웃 signal로 중단할 수 있고 close가 멈추지 않는다', async () => {
    const stub = await startStub('hang');

    await expect(fetch(`${stub.url}/api/version`, { signal: AbortSignal.timeout(200) })).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    expect(stub.requests).toEqual([{ method: 'GET', path: '/api/version' }]);
  });

  it('setMode로 실행 중에 모드를 바꾼다', async () => {
    const stub = await startStub('http-500');
    expect((await fetch(`${stub.url}/api/version`)).status).toBe(500);

    stub.setMode('ok');

    expect((await fetch(`${stub.url}/api/version`)).status).toBe(200);
  });

  it('정의되지 않은 경로는 404다', async () => {
    const stub = await startStub();

    expect((await fetch(`${stub.url}/api/unknown`)).status).toBe(404);
  });

  it('close 이후에는 연결할 수 없다', async () => {
    const stub = await startStub();
    const { url } = stub;

    await stub.close();
    stubs.splice(stubs.indexOf(stub), 1);

    await expect(fetch(`${url}/api/version`)).rejects.toThrow();
  });

  describe('POST /api/chat (NDJSON)', () => {
    const CHAT_BODY = { model: 'qwen3:8b', messages: [{ role: 'user', content: 'Hello' }], stream: true };

    function postChat(stub: OllamaStub, signal?: AbortSignal): Promise<Response> {
      return fetch(`${stub.url}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(CHAT_BODY),
        ...(signal === undefined ? {} : { signal }),
      });
    }

    async function readLines(response: Response): Promise<unknown[]> {
      const text = await response.text();
      return text
        .split('\n')
        .filter((line) => line !== '')
        .map((line): unknown => JSON.parse(line));
    }

    it('chat-ok: x-ndjson 토큰 줄들과 done 줄 하나를 보낸다 (기본 사용량 필드 포함)', async () => {
      const stub = await startStub('chat-ok', { tokens: ['가', '나'], promptEvalCount: 40, promptEvalCachedCount: 8, evalCount: 2 });

      const response = await postChat(stub);
      const lines = await readLines(response);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('application/x-ndjson');
      expect(lines).toHaveLength(3);
      expect(lines[0]).toMatchObject({ message: { role: 'assistant', content: '가' }, done: false });
      expect(lines[1]).toMatchObject({ message: { content: '나' }, done: false });
      expect(lines[2]).toMatchObject({
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 40,
        prompt_eval_cached_count: 8,
        eval_count: 2,
        total_duration: 3_000_000_000,
      });
    });

    it('ok 모드의 POST /api/chat도 chat-ok처럼 응답하고 doneReason을 바꿀 수 있다', async () => {
      const stub = await startStub('ok', { doneReason: 'length' });

      const lines = await readLines(await postChat(stub));

      expect(lines.at(-1)).toMatchObject({ done: true, done_reason: 'length' });
    });

    it('요청 본문을 파싱해 기록한다 (파싱 실패 시 원문)', async () => {
      const stub = await startStub('chat-ok');

      await postChat(stub);
      await fetch(`${stub.url}/api/chat`, { method: 'POST', body: 'not json' });

      expect(stub.chatBodies).toEqual([CHAT_BODY, 'not json']);
      expect(stub.requests.filter((request) => request.path === '/api/chat')).toHaveLength(2);
    });

    it('chat-missing-model: 404와 JSON 오류 본문', async () => {
      const stub = await startStub('chat-missing-model');

      const response = await postChat(stub);

      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'model "qwen3:8b" not found, try pulling it first' });
    });

    it('chat-error-midstream: 토큰 한 줄 뒤에 {"error"} 줄을 보내고 done은 없다', async () => {
      const stub = await startStub('chat-error-midstream');

      const lines = await readLines(await postChat(stub));

      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatchObject({ done: false });
      expect(lines[1]).toEqual({ error: 'stub stream failure' });
    });

    it('chat-invalid-line: JSON이 아닌 줄', async () => {
      const stub = await startStub('chat-invalid-line');

      const response = await postChat(stub);

      expect(response.status).toBe(200);
      expect(await response.text()).toBe('this is not json\n');
    });

    it('chat-no-done: 토큰 줄만 보내고 끝난다', async () => {
      const stub = await startStub('chat-no-done');

      const lines = await readLines(await postChat(stub));

      expect(lines).toHaveLength(2);
      for (const line of lines) {
        expect(line).toMatchObject({ done: false });
      }
    });

    it('chat-hang: 헤더도 보내지 않지만 /api/tags는 정상이다', async () => {
      const stub = await startStub('chat-hang');

      await expect(postChat(stub, AbortSignal.timeout(200))).rejects.toMatchObject({ name: 'TimeoutError' });
      expect((await fetch(`${stub.url}/api/tags`)).status).toBe(200);
      expect(stub.chatBodies).toEqual([CHAT_BODY]);
    });

    it('chat-stall: 헤더와 토큰 줄 뒤 연결을 연 채 멈춘다 (close가 멈추지 않는다)', async () => {
      const stub = await startStub('chat-stall', { tokens: ['x'] });
      const response = await postChat(stub);
      const reader = response.body?.getReader();
      const first = await reader?.read();

      expect(response.status).toBe(200);
      expect(first?.done).toBe(false);
      const second = await Promise.race([
        reader?.read().then(() => 'data'),
        new Promise<string>((resolve) =>
          setTimeout(() => {
            resolve('stalled');
          }, 150),
        ),
      ]);
      expect(second).toBe('stalled');
      await reader?.cancel();
    });

    it('lineDelayMs만큼 줄 사이를 쉰다', async () => {
      const stub = await startStub('chat-ok', { tokens: ['a', 'b'], lineDelayMs: 40 });
      const startedAt = performance.now();

      await readLines(await postChat(stub));

      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(100);
    });

    it('setChatOptions로 실행 중에 NDJSON 구성을 바꾼다', async () => {
      const stub = await startStub('chat-ok');
      stub.setChatOptions({ tokens: ['only'] });

      const lines = await readLines(await postChat(stub));

      expect(lines).toHaveLength(2);
    });
  });
});
