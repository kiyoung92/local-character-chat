import type { InstalledModel, LlmChatChunk, LlmChatRequest, LlmProvider } from '@lcc/core';
import { ModelProfileIdSchema } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import { FakeLlmProvider } from '../src/index.js';

function buildRequest(content = '안녕'): LlmChatRequest {
  return {
    profileId: ModelProfileIdSchema.parse('qwen3-8b'),
    model: 'qwen3:8b',
    messages: [{ role: 'user', content }],
    numCtx: 16_384,
    options: { temperature: 0.8 },
  };
}

async function collect(stream: AsyncIterable<LlmChatChunk>): Promise<LlmChatChunk[]> {
  const chunks: LlmChatChunk[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk);
  }
  return chunks;
}

describe('FakeLlmProvider', () => {
  it('LlmProvider 포트를 만족한다 (컴파일 타임 satisfies 검사)', () => {
    const provider = new FakeLlmProvider() satisfies LlmProvider;
    expect(typeof provider.chat).toBe('function');
    expect(typeof provider.listInstalledModels).toBe('function');
  });

  it('스크립트의 토큰을 순서대로 내보내고 done 청크 하나로 끝난다', async () => {
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['가', '나', '다'] } });

    const chunks = await collect(provider.chat(buildRequest(), new AbortController().signal));

    expect(chunks).toEqual([
      { type: 'token', text: '가' },
      { type: 'token', text: '나' },
      { type: 'token', text: '다' },
      {
        type: 'done',
        finishReason: 'stop',
        usage: {
          promptTokens: 0,
          promptCachedTokens: null,
          completionTokens: 3,
          promptEvalMs: null,
          evalMs: null,
          totalMs: null,
        },
      },
    ]);
  });

  it('토큰이 없는 스크립트도 done 청크만 내보낸다', async () => {
    const provider = new FakeLlmProvider({ defaultScript: { tokens: [], finishReason: 'length' } });

    const chunks = await collect(provider.chat(buildRequest(), new AbortController().signal));

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ type: 'done', finishReason: 'length' });
  });

  it('호출 인자(request, signal)를 순서대로 기록한다', async () => {
    const provider = new FakeLlmProvider();
    const first = new AbortController();
    const second = new AbortController();
    const firstRequest = buildRequest('첫 번째');
    const secondRequest = buildRequest('두 번째');

    await collect(provider.chat(firstRequest, first.signal));
    await collect(provider.chat(secondRequest, second.signal));

    expect(provider.chatCalls).toHaveLength(2);
    expect(provider.chatCalls[0]?.request).toBe(firstRequest);
    expect(provider.chatCalls[0]?.signal).toBe(first.signal);
    expect(provider.chatCalls[1]?.request).toBe(secondRequest);
    expect(provider.chatCalls[1]?.signal).toBe(second.signal);
  });

  it('chat은 스트림을 소비하기 전에도 호출을 기록한다', () => {
    const provider = new FakeLlmProvider();

    provider.chat(buildRequest(), new AbortController().signal);

    expect(provider.chatCalls).toHaveLength(1);
  });

  it('enqueueScript로 넣은 스크립트를 호출마다 FIFO로 소비하고 이후엔 기본 스크립트를 쓴다', async () => {
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['기본'] } });
    provider.enqueueScript({ tokens: ['하나'] }).enqueueScript({ tokens: ['둘'] });
    const { signal } = new AbortController();

    const texts: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const chunks = await collect(provider.chat(buildRequest(), signal));
      const first = chunks[0];
      texts.push(first?.type === 'token' ? first.text : '');
    }

    expect(texts).toEqual(['하나', '둘', '기본']);
  });

  it('스트리밍 도중 abort하면 다음 반복에서 AbortError로 reject된다', async () => {
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b', 'c', 'd'] } });
    const controller = new AbortController();
    const received: LlmChatChunk[] = [];

    const consume = async (): Promise<void> => {
      for await (const chunk of provider.chat(buildRequest(), controller.signal)) {
        received.push(chunk);
        if (received.length === 2) {
          controller.abort();
        }
      }
    };

    await expect(consume()).rejects.toMatchObject({ name: 'AbortError' });
    expect(received).toEqual([
      { type: 'token', text: 'a' },
      { type: 'token', text: 'b' },
    ]);
  });

  it('이미 abort된 signal이면 토큰을 하나도 내보내지 않고 reject된다', async () => {
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['a'] } });
    const controller = new AbortController();
    controller.abort();

    await expect(collect(provider.chat(buildRequest(), controller.signal))).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  it('abort 사유가 Error이면 그 Error로 reject된다 (signal.reason 계약)', async () => {
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['a'] } });
    const controller = new AbortController();
    const reason = new Error('사용자가 중단함');
    controller.abort(reason);

    await expect(collect(provider.chat(buildRequest(), controller.signal))).rejects.toBe(reason);
  });

  it('abort 사유가 Error가 아니어도 AbortError로 정규화한다', async () => {
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['a'] } });
    const controller = new AbortController();
    controller.abort('문자열 사유');

    const rejection = await collect(provider.chat(buildRequest(), controller.signal)).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(rejection).toBeInstanceOf(Error);
    expect(rejection).toMatchObject({ name: 'AbortError' });
  });

  it('토큰 사이 지연 중에 abort해도 즉시 reject된다', async () => {
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b'], tokenDelayMs: 60_000 } });
    const controller = new AbortController();
    const pending = collect(provider.chat(buildRequest(), controller.signal));

    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('failure 스크립트는 지정한 개수의 토큰 뒤에 지정한 오류로 reject된다', async () => {
    const failure = new Error('stream broke');
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b', 'c'], failure: { error: failure, afterTokens: 2 } } });
    const received: LlmChatChunk[] = [];

    const consume = async (): Promise<void> => {
      for await (const chunk of provider.chat(buildRequest(), new AbortController().signal)) {
        received.push(chunk);
      }
    };

    await expect(consume()).rejects.toBe(failure);
    expect(received).toEqual([
      { type: 'token', text: 'a' },
      { type: 'token', text: 'b' },
    ]);
  });

  it('gate가 열리기 전에는 첫 토큰을 내보내지 않고, 열리면 그대로 흘려보낸다', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b'], gate } });
    const received: LlmChatChunk[] = [];
    const consuming = (async (): Promise<void> => {
      for await (const chunk of provider.chat(buildRequest(), new AbortController().signal)) {
        received.push(chunk);
      }
    })();

    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(received).toEqual([]);

    open();
    await consuming;

    expect(received.map((chunk) => chunk.type)).toEqual(['token', 'token', 'done']);
  });

  it('gate에서 멈춘 동안에도 abort하면 즉시 reject된다', async () => {
    const provider = new FakeLlmProvider({ defaultScript: { tokens: ['a'], gate: new Promise<void>(() => undefined) } });
    const controller = new AbortController();
    const pending = collect(provider.chat(buildRequest(), controller.signal));

    controller.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('holdAfterTokens는 지정한 개수의 토큰 뒤에서 release까지 멈춘다', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const provider = new FakeLlmProvider({
      defaultScript: { tokens: ['a', 'b', 'c'], holdAfterTokens: { afterTokens: 2, release: held } },
    });
    const received: LlmChatChunk[] = [];
    const consuming = (async (): Promise<void> => {
      for await (const chunk of provider.chat(buildRequest(), new AbortController().signal)) {
        received.push(chunk);
      }
    })();

    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(received).toEqual([
      { type: 'token', text: 'a' },
      { type: 'token', text: 'b' },
    ]);

    release();
    await consuming;

    expect(received.map((chunk) => chunk.type)).toEqual(['token', 'token', 'token', 'done']);
  });

  it('holdAfterTokens가 토큰 수와 같으면 done 직전에 멈추고 abort에 즉시 반응한다', async () => {
    const provider = new FakeLlmProvider({
      defaultScript: { tokens: ['a'], holdAfterTokens: { afterTokens: 1, release: new Promise<void>(() => undefined) } },
    });
    const controller = new AbortController();
    const received: LlmChatChunk[] = [];
    const consuming = (async (): Promise<void> => {
      for await (const chunk of provider.chat(buildRequest(), controller.signal)) {
        received.push(chunk);
      }
    })();

    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    controller.abort();

    await expect(consuming).rejects.toMatchObject({ name: 'AbortError' });
    expect(received).toEqual([{ type: 'token', text: 'a' }]);
  });

  it('listInstalledModels는 설정한 모델 목록을 ok로 돌려주고 호출 횟수를 센다', async () => {
    const models: readonly InstalledModel[] = [
      { name: 'qwen3:8b', sizeBytes: 1, digest: 'sha256:abc', modifiedAt: '2026-01-01T00:00:00Z' },
    ];
    const provider = new FakeLlmProvider({ installedModels: models });

    const result = await provider.listInstalledModels(new AbortController().signal);

    expect(result).toEqual({ ok: true, value: models });
    expect(provider.listInstalledModelsCallCount).toBe(1);
  });

  it('listInstalledModels는 설정한 오류를 err로 돌려준다', async () => {
    const provider = new FakeLlmProvider({ listModelsError: { kind: 'unavailable', message: 'down' } });

    const result = await provider.listInstalledModels(new AbortController().signal);

    expect(result).toEqual({ ok: false, error: { kind: 'unavailable', message: 'down' } });
  });

  it('listInstalledModels는 abort된 signal이면 aborted 오류를 돌려준다', async () => {
    const provider = new FakeLlmProvider({ installedModels: [] });
    const controller = new AbortController();
    controller.abort();

    const result = await provider.listInstalledModels(controller.signal);

    expect(result).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  });
});
