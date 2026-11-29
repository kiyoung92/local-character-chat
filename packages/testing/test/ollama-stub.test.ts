import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_STUB_INSTALLED_MODELS, OllamaStub } from '../src/index.js';
import type { OllamaStubMode } from '../src/index.js';

const stubs: OllamaStub[] = [];

async function startStub(mode: OllamaStubMode = 'ok'): Promise<OllamaStub> {
  const stub = await OllamaStub.start({ mode });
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
});
