import { ModelProfileIdSchema } from '@lcc/shared';
import type { LlmChatChunk, LlmChatRequest } from '@lcc/core';
import { OllamaStub } from '@lcc/testing';
import type { OllamaStubChatOptions, OllamaStubMode } from '@lcc/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { LlmChatError, OllamaHttpClient, OllamaLlmProvider, toLlmFinishReason, toLlmUsage } from '../src/index.js';
import type { FetchLike } from '../src/index.js';

// OllamaLlmProvider: 청크 매핑(토큰/done/finishReason/usage), 요청 본문(snake_case), listInstalledModels 오류 매핑 (AC9, AC12, AC13, AC20)

const REQUEST: LlmChatRequest = {
  profileId: ModelProfileIdSchema.parse('qwen3-8b'),
  model: 'qwen3:8b',
  messages: [
    { role: 'system', content: 'example system' },
    { role: 'user', content: 'Hello' },
  ],
  numCtx: 16_384,
  options: { think: false, temperature: 0.8, topP: 0.9, topK: 20, repeatPenalty: 1.05, maxTokens: 1000 },
};

const stubs: OllamaStub[] = [];

async function startStub(mode: OllamaStubMode, chat?: OllamaStubChatOptions): Promise<OllamaStub> {
  const stub = await OllamaStub.start({ mode, ...(chat === undefined ? {} : { chat }) });
  stubs.push(stub);
  return stub;
}

afterEach(async () => {
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
});

async function collect(provider: OllamaLlmProvider, request: LlmChatRequest = REQUEST): Promise<LlmChatChunk[]> {
  const chunks: LlmChatChunk[] = [];
  for await (const chunk of provider.chat(request, AbortSignal.timeout(5000))) {
    chunks.push(chunk);
  }
  return chunks;
}

function lines(...objects: readonly object[]): string {
  return objects.map((object) => `${JSON.stringify(object)}\n`).join('');
}

function fixedFetch(text: string): FetchLike {
  return () => Promise.resolve(new Response(text, { status: 200 }));
}

describe('toLlmFinishReason', () => {
  it('length만 length이고 나머지(stop, 미지정, 알 수 없는 값)는 stop이다', () => {
    expect(toLlmFinishReason('length')).toBe('length');
    expect(toLlmFinishReason('stop')).toBe('stop');
    expect(toLlmFinishReason(undefined)).toBe('stop');
    expect(toLlmFinishReason('load')).toBe('stop');
    expect(toLlmFinishReason('')).toBe('stop');
  });
});

describe('toLlmUsage', () => {
  it('prompt_eval_count/cached/eval_count와 ns → ms(반올림)', () => {
    expect(
      toLlmUsage({
        model: 'm',
        done: true,
        prompt_eval_count: 40,
        prompt_eval_cached_count: 8,
        eval_count: 3,
        prompt_eval_duration: 1_499_999,
        eval_duration: 1_500_000,
        total_duration: 3_000_000_000,
      }),
    ).toEqual({
      promptTokens: 40,
      promptCachedTokens: 8,
      completionTokens: 3,
      promptEvalMs: 1,
      evalMs: 2,
      totalMs: 3000,
    });
  });

  it('없는 필드는 null이고 eval_count가 없으면 0이다', () => {
    expect(toLlmUsage({ model: 'm', done: true })).toEqual({
      promptTokens: null,
      promptCachedTokens: null,
      completionTokens: 0,
      promptEvalMs: null,
      evalMs: null,
      totalMs: null,
    });
  });

  it('0은 null이 아니라 0으로 보존한다 (캐시 0개)', () => {
    expect(toLlmUsage({ model: 'm', done: true, prompt_eval_count: 0, prompt_eval_cached_count: 0, eval_count: 0 })).toMatchObject({
      promptTokens: 0,
      promptCachedTokens: 0,
      completionTokens: 0,
    });
  });
});

describe('OllamaLlmProvider.chat (OllamaStub)', () => {
  it('토큰 청크 뒤에 done 하나로 끝나고 usage를 매핑한다', async () => {
    const stub = await startStub('chat-ok', {
      tokens: ['안', '녕'],
      promptEvalCount: 40,
      promptEvalCachedCount: 8,
      evalCount: 2,
    });

    const chunks = await collect(new OllamaLlmProvider(new OllamaHttpClient(stub.url)));

    expect(chunks).toEqual([
      { type: 'token', text: '안' },
      { type: 'token', text: '녕' },
      {
        type: 'done',
        finishReason: 'stop',
        usage: {
          promptTokens: 40,
          promptCachedTokens: 8,
          completionTokens: 2,
          promptEvalMs: 500,
          evalMs: 1500,
          totalMs: 3000,
        },
      },
    ]);
  });

  it('done_reason length는 finishReason length', async () => {
    const stub = await startStub('chat-ok', { doneReason: 'length' });

    const chunks = await collect(new OllamaLlmProvider(new OllamaHttpClient(stub.url)));

    expect(chunks.at(-1)).toMatchObject({ type: 'done', finishReason: 'length' });
  });

  it('요청 본문: camelCase → snake_case, think:false, 프롬프트 문자열 필드 없음 (AC9, AC20)', async () => {
    const stub = await startStub('chat-ok');

    await collect(new OllamaLlmProvider(new OllamaHttpClient(stub.url)));

    expect(stub.chatBodies).toEqual([
      {
        model: 'qwen3:8b',
        messages: [
          { role: 'system', content: 'example system' },
          { role: 'user', content: 'Hello' },
        ],
        stream: true,
        think: false,
        options: { num_ctx: 16_384, num_predict: 1000, temperature: 0.8, top_p: 0.9, top_k: 20, repeat_penalty: 1.05 },
      },
    ]);
  });

  it('실패는 LlmChatError로 그대로 전달한다 (연결 실패와 404)', async () => {
    const stub = await startStub('chat-missing-model');
    const provider = new OllamaLlmProvider(new OllamaHttpClient(stub.url));

    const error = await collect(provider).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(LlmChatError);
    expect(error).toMatchObject({ failure: { kind: 'model_not_installed', model: 'qwen3:8b' } });
  });
});

describe('OllamaLlmProvider.chat (fetch 대체)', () => {
  it('빈 content 토큰은 내보내지 않는다', async () => {
    const text = lines(
      { model: 'm', message: { role: 'assistant', content: '' }, done: false },
      { model: 'm', message: { role: 'assistant', content: 'a' }, done: false },
      { model: 'm', done: true },
    );

    const chunks = await collect(new OllamaLlmProvider(new OllamaHttpClient('http://ollama.example', fixedFetch(text))));

    expect(chunks.map((chunk) => chunk.type)).toEqual(['token', 'done']);
  });

  it('thinking 청크는 버린다', async () => {
    const text = lines(
      { model: 'm', message: { role: 'assistant', content: '', thinking: 'private chain' }, done: false },
      { model: 'm', message: { role: 'assistant', content: 'a' }, done: false },
      { model: 'm', done: true, done_reason: 'stop' },
    );

    const chunks = await collect(new OllamaLlmProvider(new OllamaHttpClient('http://ollama.example', fixedFetch(text))));

    expect(JSON.stringify(chunks)).not.toContain('private chain');
    expect(chunks).toHaveLength(2);
  });

  it('done 줄에 content가 있으면 토큰을 먼저 내보낸 뒤 done을 내보낸다', async () => {
    const text = lines({ model: 'm', message: { role: 'assistant', content: 'z' }, done: true });

    const chunks = await collect(new OllamaLlmProvider(new OllamaHttpClient('http://ollama.example', fixedFetch(text))));

    expect(chunks.map((chunk) => chunk.type)).toEqual(['token', 'done']);
  });
});

describe('OllamaLlmProvider.listInstalledModels', () => {
  it('태그를 InstalledModel로 바꾼다', async () => {
    const stub = await startStub('ok');

    const result = await new OllamaLlmProvider(new OllamaHttpClient(stub.url)).listInstalledModels(AbortSignal.timeout(2000));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.map((model) => model.name)).toEqual(['qwen3:8b', 'bge-m3:latest']);
      expect(result.value[0]).toMatchObject({ sizeBytes: 1_000_000, modifiedAt: '2026-01-01T00:00:00Z' });
      expect(Object.keys(result.value[0] ?? {}).sort()).toEqual(['digest', 'modifiedAt', 'name', 'sizeBytes']);
    }
  });

  it('http-500은 unavailable, invalid-json은 invalid_response로 매핑한다', async () => {
    const http500 = await startStub('http-500');
    const invalid = await startStub('invalid-json');

    const first = await new OllamaLlmProvider(new OllamaHttpClient(http500.url)).listInstalledModels(AbortSignal.timeout(2000));
    const second = await new OllamaLlmProvider(new OllamaHttpClient(invalid.url)).listInstalledModels(AbortSignal.timeout(2000));

    expect(first).toMatchObject({ ok: false, error: { kind: 'unavailable' } });
    expect(second).toMatchObject({ ok: false, error: { kind: 'invalid_response' } });
  });

  it('timeout은 unavailable, 호출자 abort는 aborted로 매핑한다', async () => {
    const stub = await startStub('hang');
    const provider = new OllamaLlmProvider(new OllamaHttpClient(stub.url));

    const timedOut = await provider.listInstalledModels(AbortSignal.timeout(100));
    const controller = new AbortController();
    const pending = provider.listInstalledModels(controller.signal);
    setTimeout(() => {
      controller.abort();
    }, 30);
    const aborted = await pending;

    expect(timedOut).toMatchObject({ ok: false, error: { kind: 'unavailable' } });
    expect(aborted).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  });
});
