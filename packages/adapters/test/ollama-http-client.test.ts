import { createServer } from 'node:net';

import { OllamaStub } from '@lcc/testing';
import type { OllamaStubMode } from '@lcc/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { OllamaHttpClient, normalizeModelTag } from '../src/index.js';
import type { FetchLike } from '../src/index.js';

const stubs: OllamaStub[] = [];

async function startStub(mode: OllamaStubMode = 'ok', installedModels?: readonly string[]): Promise<OllamaStub> {
  const stub = await OllamaStub.start({ mode, ...(installedModels === undefined ? {} : { installedModels }) });
  stubs.push(stub);
  return stub;
}

// 아무도 듣지 않는 로컬 포트를 얻는다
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

function jsonFetch(status: number, body: unknown): FetchLike {
  return () => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
}

afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
});

describe('normalizeModelTag', () => {
  const CASES: readonly (readonly [string, string])[] = [
    ['bge-m3', 'bge-m3:latest'],
    ['bge-m3:latest', 'bge-m3:latest'],
    ['qwen3:8b', 'qwen3:8b'],
    ['qwen3', 'qwen3:latest'],
    ['  qwen3:8b  ', 'qwen3:8b'],
    // 레지스트리 경로 안의 콜론(포트)은 태그가 아니다
    ['hf.co/org/model', 'hf.co/org/model:latest'],
    ['hf.co/org/model:Q4_K_M', 'hf.co/org/model:Q4_K_M'],
    ['localhost:5000/org/model', 'localhost:5000/org/model:latest'],
  ];

  for (const [input, expected] of CASES) {
    it(`${JSON.stringify(input)} -> ${expected}`, () => {
      expect(normalizeModelTag(input)).toBe(expected);
    });
  }
});

describe('OllamaHttpClient (OllamaStub)', () => {
  it('getVersion: 버전 문자열을 돌려준다', async () => {
    const stub = await startStub();
    const result = await new OllamaHttpClient(stub.url).getVersion(AbortSignal.timeout(2000));
    expect(result).toEqual({ ok: true, value: { version: '0.0.0-stub' } });
  });

  it('listTags: 설치된 모델 목록을 돌려주고 알 수 없는 키는 제거한다', async () => {
    const stub = await startStub('ok', ['qwen3:8b', 'bge-m3:latest']);
    const result = await new OllamaHttpClient(stub.url).listTags(AbortSignal.timeout(2000));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.map((tag) => tag.name)).toEqual(['qwen3:8b', 'bge-m3:latest']);
      expect(Object.keys(result.value[0] ?? {}).sort()).toEqual(['digest', 'model', 'modified_at', 'name', 'size']);
    }
  });

  it('baseUrl 끝의 슬래시를 정리한다', async () => {
    const stub = await startStub();
    const result = await new OllamaHttpClient(`${stub.url}///`).getVersion(AbortSignal.timeout(2000));
    expect(result.ok).toBe(true);
    expect(stub.requests.map((request) => request.path)).toEqual(['/api/version']);
  });

  it('http-500 모드: http_status 오류와 상태 코드를 돌려주고 응답 본문은 메시지에 싣지 않는다', async () => {
    const stub = await startStub('http-500');
    const result = await new OllamaHttpClient(stub.url).listTags(AbortSignal.timeout(2000));

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual({
        kind: 'http_status',
        status: 500,
        message: 'ollama /api/tags responded with HTTP 500',
      });
      expect(result.error.message).not.toContain('stub internal error');
    }
  });

  it('invalid-json 모드: invalid_response (JSON 아님)', async () => {
    const stub = await startStub('invalid-json');
    const result = await new OllamaHttpClient(stub.url).listTags(AbortSignal.timeout(2000));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'invalid_response', message: 'ollama /api/tags returned a non-JSON body' },
    });
  });

  it('hang 모드: 제한 시간 신호가 만료되면 timeout 오류다', async () => {
    const stub = await startStub('hang');
    const started = performance.now();

    const result = await new OllamaHttpClient(stub.url).getVersion(AbortSignal.timeout(150));

    expect(result).toEqual({ ok: false, error: { kind: 'timeout', message: 'ollama request timed out' } });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('호출자가 중단하면 aborted 오류다 (timeout과 구분)', async () => {
    const stub = await startStub('hang');
    const controller = new AbortController();
    const pending = new OllamaHttpClient(stub.url).getVersion(controller.signal);
    setTimeout(() => {
      controller.abort();
    }, 50);

    const result = await pending;

    expect(result).toEqual({ ok: false, error: { kind: 'aborted', message: 'ollama request aborted' } });
  });

  it('이미 중단된 신호로 호출하면 요청 없이 aborted다', async () => {
    const stub = await startStub();
    const controller = new AbortController();
    controller.abort();

    const result = await new OllamaHttpClient(stub.url).getVersion(controller.signal);

    expect(result.ok ? 'ok' : result.error.kind).toBe('aborted');
    expect(stub.requests).toEqual([]);
  });

  it('연결할 수 없으면 connection 오류이며 URL을 메시지에 싣지 않는다', async () => {
    const port = await closedPort();
    const client = new OllamaHttpClient(`http://example_user:example-secret-value@127.0.0.1:${String(port)}`);

    const result = await client.getVersion(AbortSignal.timeout(2000));

    expect(result).toEqual({ ok: false, error: { kind: 'connection', message: 'cannot connect to ollama' } });
    expect(JSON.stringify(result)).not.toContain('example-secret-value');
  });
});

describe('OllamaHttpClient (fetch 대체)', () => {
  it('응답 형태가 스키마와 다르면 invalid_response다', async () => {
    const client = new OllamaHttpClient('http://ollama.example', jsonFetch(200, { models: [{ name: 'x' }] }));
    const result = await client.listTags(AbortSignal.timeout(1000));
    expect(result).toEqual({
      ok: false,
      error: { kind: 'invalid_response', message: 'ollama /api/tags returned an unexpected response shape' },
    });
  });

  it('version이 비어 있으면 invalid_response다', async () => {
    const client = new OllamaHttpClient('http://ollama.example', jsonFetch(200, { version: '' }));
    const result = await client.getVersion(AbortSignal.timeout(1000));
    expect(result.ok ? 'ok' : result.error.kind).toBe('invalid_response');
  });

  it('404 같은 오류 상태도 http_status로 분류한다', async () => {
    const client = new OllamaHttpClient('http://ollama.example', jsonFetch(404, { error: 'nope' }));
    const result = await client.getVersion(AbortSignal.timeout(1000));
    expect(result.ok ? 'ok' : result.error).toMatchObject({ kind: 'http_status', status: 404 });
  });

  it('TimeoutError로 reject되는 fetch는 timeout으로 분류한다', async () => {
    const fetchImpl: FetchLike = () => Promise.reject(new DOMException('The operation timed out', 'TimeoutError'));
    const result = await new OllamaHttpClient('http://ollama.example', fetchImpl).getVersion(new AbortController().signal);
    expect(result.ok ? 'ok' : result.error.kind).toBe('timeout');
  });

  it('요청 URL을 baseUrl + 경로로 만든다', async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = (input) => {
      urls.push(input);
      return Promise.resolve(new Response(JSON.stringify({ version: '1.2.3' })));
    };
    await new OllamaHttpClient('http://ollama.example:11434/', fetchImpl).getVersion(new AbortController().signal);
    expect(urls).toEqual(['http://ollama.example:11434/api/version']);
  });
});
