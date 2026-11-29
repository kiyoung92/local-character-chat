import { OllamaHttpClient } from '@lcc/adapters';
import type { FetchLike, OllamaClientError } from '@lcc/adapters';
import { describe, expect, it } from 'vitest';

import { compareModels, OllamaProbe, ollamaErrorCode } from '../src/health/probes/ollama.probe.js';
import { loadRealModels } from './support.js';

describe('ollamaErrorCode (Ollama 클라이언트 오류 -> 헬스 오류 코드)', () => {
  const CASES: readonly (readonly [OllamaClientError['kind'], string])[] = [
    ['timeout', 'TIMEOUT'],
    ['aborted', 'TIMEOUT'],
    ['connection', 'CONNECTION_FAILED'],
    ['http_status', 'INVALID_RESPONSE'],
    ['invalid_response', 'INVALID_RESPONSE'],
  ];

  for (const [kind, expected] of CASES) {
    it(`${kind} -> ${expected}`, () => {
      expect(ollamaErrorCode({ kind, message: 'x' })).toBe(expected);
    });
  }
});

describe('compareModels (models.yaml 프로필과 설치된 태그 대조)', () => {
  it('설치된 태그와 일치하는 프로필만 installed=true이고 기본 프로필에 isDefault가 붙는다', async () => {
    const config = await loadRealModels();

    const models = compareModels(config, ['qwen3:8b', 'bge-m3:latest', 'other:1b']);

    expect(models.map((entry) => [entry.profileId, entry.installed, entry.isDefault, entry.kind])).toEqual([
      ['qwen3-8b', true, true, 'chat'],
      ['exaone-3.5-7.8b', false, false, 'chat'],
      ['mistral-nemo-12b', false, false, 'chat'],
      ['gemma3-12b', false, false, 'chat'],
      ['qwen3-4b', false, false, 'chat'],
      ['bge-m3', true, true, 'embed'],
    ]);
  });

  it('태그가 없는 프로필 모델(bge-m3)은 :latest 태그로 설치된 것과 일치한다', async () => {
    const config = await loadRealModels();
    const embed = compareModels(config, ['bge-m3:latest']).find((entry) => entry.profileId === 'bge-m3');
    expect(embed?.installed).toBe(true);
  });

  it('설치된 태그 이름이 태그 없이 와도 :latest로 정규화해 일치시킨다', async () => {
    const config = await loadRealModels();
    const embed = compareModels(config, ['bge-m3']).find((entry) => entry.profileId === 'bge-m3');
    expect(embed?.installed).toBe(true);
  });

  it('다른 태그(qwen3:4b)는 qwen3:8b로 취급하지 않는다', async () => {
    const config = await loadRealModels();
    const models = compareModels(config, ['qwen3:4b']);
    expect(models.find((entry) => entry.profileId === 'qwen3-8b')?.installed).toBe(false);
    expect(models.find((entry) => entry.profileId === 'qwen3-4b')?.installed).toBe(true);
  });

  it('설치된 모델이 없으면 모두 installed=false이고 이미지 프로필은 목록에 없다', async () => {
    const config = await loadRealModels();
    const models = compareModels(config, []);
    expect(models.every((entry) => !entry.installed)).toBe(true);
    expect(models.map((entry) => entry.profileId)).not.toContain('flux2-klein-4b');
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function tag(name: string): Record<string, unknown> {
  return { name, model: name, size: 1, digest: 'sha256:x', modified_at: '2026-01-01T00:00:00Z' };
}

// 경로별 응답을 돌려주는 fetch 대역
function routedFetch(routes: Readonly<Record<string, () => Promise<Response>>>): FetchLike {
  return (input) => {
    const route = Object.entries(routes).find(([suffix]) => input.endsWith(suffix));
    return route === undefined ? Promise.resolve(jsonResponse({}, 404)) : route[1]();
  };
}

describe('OllamaProbe.check', () => {
  async function probeWith(fetchImpl: FetchLike): Promise<OllamaProbe> {
    return new OllamaProbe(new OllamaHttpClient('http://ollama.example', fetchImpl), await loadRealModels());
  }

  it('버전과 모델 대조 결과를 담은 up을 돌려준다', async () => {
    const probe = await probeWith(
      routedFetch({
        '/api/version': () => Promise.resolve(jsonResponse({ version: '0.9.9' })),
        '/api/tags': () => Promise.resolve(jsonResponse({ models: [tag('qwen3:8b'), tag('bge-m3:latest')] })),
      }),
    );

    const result = await probe.check(AbortSignal.timeout(1000));

    expect(result.status).toBe('up');
    if (result.status === 'up') {
      expect(result.version).toBe('0.9.9');
      expect(result.models.filter((entry) => entry.installed).map((entry) => entry.profileId)).toEqual(['qwen3-8b', 'bge-m3']);
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('/api/version이 실패하면 오류 코드가 매핑된 down이다', async () => {
    const probe = await probeWith(
      routedFetch({
        '/api/version': () => Promise.resolve(jsonResponse({ error: 'x' }, 500)),
        '/api/tags': () => Promise.resolve(jsonResponse({ models: [] })),
      }),
    );

    const result = await probe.check(AbortSignal.timeout(1000));

    expect(result).toMatchObject({ status: 'down', error: { code: 'INVALID_RESPONSE', message: 'ollama: unexpected response' } });
  });

  it('/api/tags가 잘못된 형식이면 INVALID_RESPONSE down이다', async () => {
    const probe = await probeWith(
      routedFetch({
        '/api/version': () => Promise.resolve(jsonResponse({ version: '1' })),
        '/api/tags': () => Promise.resolve(jsonResponse({ models: 'nope' })),
      }),
    );

    const result = await probe.check(AbortSignal.timeout(1000));

    expect(result).toMatchObject({ status: 'down', error: { code: 'INVALID_RESPONSE' } });
  });

  it('연결할 수 없으면 CONNECTION_FAILED down이며 원본 오류 내용을 싣지 않는다', async () => {
    const probe = await probeWith(() => Promise.reject(new TypeError('fetch failed http://192.0.2.7:11434 ECONNREFUSED')));

    const result = await probe.check(AbortSignal.timeout(1000));

    expect(result).toMatchObject({ status: 'down', error: { code: 'CONNECTION_FAILED', message: 'ollama: connection failed' } });
    expect(JSON.stringify(result)).not.toContain('192.0.2.7');
  });

  it('신호가 만료되면 TIMEOUT down이다', async () => {
    const probe = await probeWith((_, init) => new Promise<Response>((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'));
      });
    }));

    const result = await probe.check(AbortSignal.timeout(60));

    expect(result).toMatchObject({ status: 'down', error: { code: 'TIMEOUT', message: 'ollama: health check timed out' } });
  });
});
