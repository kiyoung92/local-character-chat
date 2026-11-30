import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';

import { LlmChatError, selectableChatProfile } from '@lcc/adapters';
import type { ServerEnv } from '@lcc/adapters';
import type { BufferedEvent, LlmChatFailure } from '@lcc/core';
import type { ChatRepository } from '@lcc/db';
import { FakeLlmProvider } from '@lcc/testing';
import { GenerationIdSchema, ModelProfileIdSchema, SessionIdSchema, UserIdSchema, newMessageId } from '@lcc/shared';
import type { ChatModelProfile, GenerationId, MessageId, SessionId } from '@lcc/shared';
import { pino } from 'pino';
import type { Logger } from 'pino';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildChatContext } from '../src/chat-context/context-builder.js';
import type { ChatContext } from '../src/chat-context/context-builder.js';
import { GenerationRegistry } from '../src/chat/generation-registry.js';
import {
  GENERATION_SHUTDOWN_WAIT_MS,
  GenerationRunner,
  GenerationShutdownError,
  GenerationTimeoutError,
  classifyGenerationFailure,
  stripNul,
} from '../src/chat/generation-runner.js';
import type { GenerationJob } from '../src/chat/generation-runner.js';
import { GenerationStreams } from '../src/chat/generation-streams.js';
import { InMemoryGenerationBuffer } from '../src/chat/in-memory-generation-buffer.js';
import { toLlmChatRequest } from '../src/chat/llm-request.js';
import { buildEnv, loadRealModels } from './support.js';

// 생성 러너 (AC12, AC13, AC15, AC16, AC17): 완료 저장 → done 순서, 실패 분류와 부분 응답 저장, 첫 토큰/유휴 제한 시간(fake timers),
// 구독자와 무관한 실행, 종료 시 interrupted, 부팅 정리, 한 줄 로그와 sentinel

const OWNER = UserIdSchema.parse(randomUUID());
const SENTINEL = 'example-sentinel-runner-secret-91c2';

let profile: ChatModelProfile;

beforeAll(async () => {
  const models = await loadRealModels();
  const found = selectableChatProfile(models, ModelProfileIdSchema.parse('qwen3-8b'), 'chat');
  if (found === undefined) {
    throw new Error('qwen3-8b profile missing');
  }
  profile = found;
});

type ChatMock = {
  [Key in keyof ChatRepository]: ReturnType<typeof vi.fn<ChatRepository[Key]>>;
};

function fakeChat(overrides: Partial<ChatRepository> = {}): ChatMock {
  return {
    findIdempotency: vi.fn<ChatRepository['findIdempotency']>(overrides.findIdempotency ?? (() => Promise.resolve(undefined))),
    sendMessage: vi.fn<ChatRepository['sendMessage']>(overrides.sendMessage ?? (() => Promise.resolve({ kind: 'not_found' }))),
    completeGeneration: vi.fn<ChatRepository['completeGeneration']>(overrides.completeGeneration ?? (() => Promise.resolve(true))),
    failGeneration: vi.fn<ChatRepository['failGeneration']>(overrides.failGeneration ?? (() => Promise.resolve(true))),
    failOrphanedGenerations: vi.fn<ChatRepository['failOrphanedGenerations']>(overrides.failOrphanedGenerations ?? (() => Promise.resolve(0))),
  };
}

function capturedLogger(): { readonly logger: Logger; readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (line !== '') {
          const parsed: unknown = JSON.parse(line);
          if (typeof parsed === 'object' && parsed !== null) {
            // 프로세스 고정 필드(pid, hostname)는 검사 대상이 아니다
            lines.push(Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== 'pid' && key !== 'hostname')));
          }
        }
      }
      callback();
    },
  });
  return { logger: pino({ level: 'info' }, sink), lines };
}

interface Harness {
  readonly runner: GenerationRunner;
  readonly buffer: InMemoryGenerationBuffer;
  readonly registry: GenerationRegistry;
  readonly streams: GenerationStreams;
  readonly chat: ChatMock;
  readonly llm: FakeLlmProvider;
  readonly lines: Record<string, unknown>[];
  readonly env: ServerEnv;
}

function harness(options: { readonly llm?: FakeLlmProvider; readonly chat?: ChatMock; readonly env?: Record<string, string> } = {}): Harness {
  const env = buildEnv({ GENERATION_START_TIMEOUT_MS: '1000', GENERATION_IDLE_TIMEOUT_MS: '1000', ...options.env });
  const { logger, lines } = capturedLogger();
  const buffer = new InMemoryGenerationBuffer(60_000);
  const registry = new GenerationRegistry();
  const streams = new GenerationStreams(buffer, env, logger, registry);
  const llm = options.llm ?? new FakeLlmProvider();
  const chat = options.chat ?? fakeChat();
  const runner = new GenerationRunner(llm, chat, buffer, registry, streams, env, logger);
  return { runner, buffer, registry, streams, chat, llm, lines, env };
}

function contextWithSentinels(): ChatContext {
  const result = buildChatContext({
    characterName: `${SENTINEL}-name`,
    version: { lang: 'ko', systemPrompt: `${SENTINEL}-system`, description: `${SENTINEL}-desc`, personality: '', scenario: '', exampleDialogs: [], postHistoryInstructions: '' },
    persona: { name: `${SENTINEL}-persona`, description: `${SENTINEL}-persona-desc` },
    profile,
    history: [{ id: newMessageId(), role: 'user', content: `${SENTINEL}-history`, status: 'complete' }],
    latestUserMessage: `${SENTINEL}-latest`,
    estimator: { method: 'heuristic', tokenizerId: null, count: (text) => text.length },
  });
  if (!result.ok) {
    throw new Error('context build failed');
  }
  return result.value;
}

interface Started {
  readonly job: GenerationJob;
  readonly generationId: GenerationId;
  readonly assistantMessageId: MessageId;
  readonly sessionId: SessionId;
}

// 서비스처럼 버퍼를 열고 레지스트리를 예약한 뒤 러너를 시작한다
function begin(h: Harness): Started {
  const assistantMessageId = newMessageId();
  const generationId = GenerationIdSchema.parse(assistantMessageId);
  const sessionId = SessionIdSchema.parse(randomUUID());
  const context = contextWithSentinels();
  h.buffer.open(generationId, OWNER, {
    generationId,
    userMessageId: newMessageId(),
    assistantMessageId,
    modelProfileId: profile.id,
    context: { truncated: false, excludedCount: 0, firstIncludedMessageId: null },
  });
  h.registry.reserve(assistantMessageId);
  const job: GenerationJob = { generationId, sessionId, assistantMessageId, profile, context, contextReadMs: 4.2, contextBuildMs: 1.1 };
  h.runner.start(job);
  return { job, generationId, assistantMessageId, sessionId };
}

async function eventsOf(h: Harness, id: GenerationId): Promise<BufferedEvent[]> {
  const events: BufferedEvent[] = [];
  for await (const event of h.buffer.read(id, 0, new AbortController().signal)) {
    events.push(event);
  }
  return events;
}

function finishedLogs(h: Harness): Record<string, unknown>[] {
  return h.lines.filter((line) => line['msg'] === 'generation finished');
}

describe('classifyGenerationFailure', () => {
  const live = new AbortController().signal;

  const CASES: readonly (readonly [string, LlmChatFailure, string])[] = [
    ['connection', { kind: 'connection' }, 'ollama_unavailable'],
    ['model_not_installed', { kind: 'model_not_installed', model: 'example-model:1b' }, 'model_not_installed'],
    ['http_status', { kind: 'http_status', status: 503 }, 'internal'],
    ['invalid_response', { kind: 'invalid_response' }, 'internal'],
    ['stream_error', { kind: 'stream_error' }, 'internal'],
  ];

  for (const [name, failure, code] of CASES) {
    it(`LlmChatError ${name} → ${code}`, () => {
      expect(classifyGenerationFailure(new LlmChatError(failure), live)).toBe(code);
    });
  }

  it('알 수 없는 오류(일반 Error, 문자열, undefined)는 internal이다', () => {
    expect(classifyGenerationFailure(new Error('boom'), live)).toBe('internal');
    expect(classifyGenerationFailure('boom', live)).toBe('internal');
    expect(classifyGenerationFailure(undefined, live)).toBe('internal');
  });

  it('abort 사유가 GenerationTimeoutError면 timeout, GenerationShutdownError면 interrupted (제공자 오류보다 우선)', () => {
    const timedOut = new AbortController();
    timedOut.abort(new GenerationTimeoutError('first_token'));
    const stopped = new AbortController();
    stopped.abort(new GenerationShutdownError());

    expect(classifyGenerationFailure(new LlmChatError({ kind: 'connection' }), timedOut.signal)).toBe('timeout');
    expect(classifyGenerationFailure(new Error('x'), stopped.signal)).toBe('interrupted');
  });

  it('abort됐어도 사유가 러너의 것이 아니면 오류 자체로 분류한다', () => {
    const other = new AbortController();
    other.abort(new Error('someone else'));

    expect(classifyGenerationFailure(new LlmChatError({ kind: 'connection' }), other.signal)).toBe('ollama_unavailable');
  });
});

describe('성공 경로 (AC12)', () => {
  it('토큰을 버퍼에 순서대로 넣고 done으로 끝낸다 (offset 0..n-1, 종료 n)', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: ['안', '녕', '하세요'], finishReason: 'length' } }) });

    const { generationId } = begin(h);
    await h.runner.whenIdle();

    const events = await eventsOf(h, generationId);
    expect(events.map((event) => event.type)).toEqual(['token', 'token', 'token', 'done']);
    expect(events.map((event) => event.offset)).toEqual([0, 1, 2, 3]);
    expect(events.filter((event) => event.type === 'token').map((event) => event.text)).toEqual(['안', '녕', '하세요']);
    expect(events.at(-1)).toMatchObject({ type: 'done', finishReason: 'length' });
  });

  it('저장한 내용은 토큰을 이어 붙인 것과 같고 사용량·종료 사유가 함께 저장된다', async () => {
    const usage = { promptTokens: 321, promptCachedTokens: 12, completionTokens: 3, promptEvalMs: null, evalMs: null, totalMs: null };
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b', 'c'], usage, finishReason: 'stop' } }) });

    const { job } = begin(h);
    await h.runner.whenIdle();

    expect(h.chat.completeGeneration).toHaveBeenCalledTimes(1);
    expect(h.chat.completeGeneration).toHaveBeenCalledWith({
      sessionId: job.sessionId,
      assistantMessageId: job.assistantMessageId,
      content: 'abc',
      promptTokens: 321,
      completionTokens: 3,
      finishReason: 'stop',
    });
    expect(h.chat.failGeneration).not.toHaveBeenCalled();
  });

  it('DB 저장이 끝난 "뒤"에 버퍼에 done을 넣는다 (저장이 느려도 순서가 바뀌지 않는다)', async () => {
    const order: string[] = [];
    const chat = fakeChat({
      completeGeneration: async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 30));
        order.push('persisted');
        return true;
      },
    });
    const h = harness({ chat, llm: new FakeLlmProvider({ defaultScript: { tokens: ['a'] } }) });
    const originalComplete = h.buffer.complete.bind(h.buffer);
    vi.spyOn(h.buffer, 'complete').mockImplementation((id, terminal) => {
      order.push(`buffer.${terminal.type}`);
      return originalComplete(id, terminal);
    });

    begin(h);
    await h.runner.whenIdle();

    expect(order).toEqual(['persisted', 'buffer.done']);
  });

  it('저장이 끝나기 전에는 구독자가 done을 받지 못한다 (토큰만 보인다)', async () => {
    let finishPersist: () => void = () => undefined;
    const persistGate = new Promise<void>((resolve) => {
      finishPersist = resolve;
    });
    const chat = fakeChat({
      completeGeneration: async () => {
        await persistGate;
        return true;
      },
    });
    const h = harness({ chat, llm: new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b'] } }) });

    const { generationId } = begin(h);
    await vi.waitFor(() => {
      expect(h.chat.completeGeneration).toHaveBeenCalledTimes(1);
    });
    const snapshot = h.buffer.subscribe(OWNER, generationId);
    expect(snapshot.ok).toBe(true);
    const duringPersist = await Promise.race([
      eventsOf(h, generationId).then((events) => events.map((event) => event.type)),
      new Promise<string>((resolve) =>
        setTimeout(() => {
          resolve('pending');
        }, 50),
      ),
    ]);
    expect(duringPersist).toBe('pending');

    finishPersist();
    await h.runner.whenIdle();

    expect((await eventsOf(h, generationId)).map((event) => event.type)).toEqual(['token', 'token', 'done']);
  });

  it('LLM에는 프로필과 컨텍스트로 만든 요청을 넘기고 모델 호출은 한 번이다', async () => {
    const h = harness();

    const { job } = begin(h);
    await h.runner.whenIdle();

    expect(h.llm.chatCalls).toHaveLength(1);
    expect(h.llm.chatCalls[0]?.request).toEqual(toLlmChatRequest(profile, job.context));
  });

  it('빈 문자열 토큰은 버퍼에 넣지 않는다', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: ['', 'a', ''] } }) });

    const { generationId, job } = begin(h);
    await h.runner.whenIdle();

    expect((await eventsOf(h, generationId)).filter((event) => event.type === 'token').map((event) => event.text)).toEqual(['a']);
    expect(h.chat.completeGeneration).toHaveBeenCalledWith(expect.objectContaining({ content: 'a', assistantMessageId: job.assistantMessageId }));
  });

  it('끝나면 레지스트리 예약이 해제되고 실행 중인 러너가 없다', async () => {
    const h = harness();

    const { assistantMessageId } = begin(h);
    expect(h.registry.isLive(assistantMessageId)).toBe(true);
    await h.runner.whenIdle();

    expect(h.registry.isLive(assistantMessageId)).toBe(false);
    expect(h.runner.runningCount).toBe(0);
  });

  it('저장이 0행(이미 정리된 행)이면 완료로 알리지 않고 internal 오류 이벤트를 보낸다', async () => {
    const chat = fakeChat({ completeGeneration: () => Promise.resolve(false) });
    const h = harness({ chat });

    const { generationId } = begin(h);
    await h.runner.whenIdle();

    const events = await eventsOf(h, generationId);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'internal' });
    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(h.chat.failGeneration).not.toHaveBeenCalled();
  });
});

describe('실패 경로 (AC13)', () => {
  it('N개 토큰 뒤 일반 오류: 부분 응답이 failed 행으로 저장되고 internal 오류 이벤트가 마지막이다', async () => {
    const failure = new Error(`${SENTINEL}-provider-detail`);
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: ['부', '분', '응', '답'], failure: { error: failure, afterTokens: 2 } } }) });

    const { generationId, job } = begin(h);
    await h.runner.whenIdle();

    expect(h.chat.failGeneration).toHaveBeenCalledWith({ sessionId: job.sessionId, assistantMessageId: job.assistantMessageId, content: '부분', errorCode: 'internal' });
    expect(h.chat.completeGeneration).not.toHaveBeenCalled();
    const events = await eventsOf(h, generationId);
    expect(events.map((event) => event.type)).toEqual(['token', 'token', 'error']);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'internal', message: '응답을 만드는 중 오류가 발생했습니다.' });
  });

  const CLASSIFIED: readonly (readonly [string, LlmChatFailure, string, string])[] = [
    ['connection', { kind: 'connection' }, 'ollama_unavailable', 'Ollama에 연결할 수 없어 응답을 만들지 못했습니다. Ollama가 실행 중인지 확인하세요.'],
    ['model_not_installed', { kind: 'model_not_installed', model: 'qwen3:8b' }, 'model_not_installed', '모델 qwen3:8b이(가) 설치되어 있지 않습니다. `ollama pull qwen3:8b`로 설치하거나 다른 모델을 선택하세요.'],
    ['stream_error', { kind: 'stream_error' }, 'internal', '응답을 만드는 중 오류가 발생했습니다.'],
    ['http_status', { kind: 'http_status', status: 500 }, 'internal', '응답을 만드는 중 오류가 발생했습니다.'],
    ['invalid_response', { kind: 'invalid_response' }, 'internal', '응답을 만드는 중 오류가 발생했습니다.'],
  ];

  for (const [name, llmFailure, code, message] of CLASSIFIED) {
    it(`LlmChatError ${name}: 행 error_code ${code}, 오류 이벤트의 한국어 문구`, async () => {
      const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: [], failure: { error: new LlmChatError(llmFailure), afterTokens: 0 } } }) });

      const { generationId, job } = begin(h);
      await h.runner.whenIdle();

      expect(h.chat.failGeneration).toHaveBeenCalledWith({ sessionId: job.sessionId, assistantMessageId: job.assistantMessageId, content: '', errorCode: code });
      expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'error', code, message });
    });
  }

  it('실패 저장이 끝난 "뒤"에 error 이벤트를 버퍼에 넣는다', async () => {
    const order: string[] = [];
    const chat = fakeChat({
      failGeneration: async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 30));
        order.push('persisted');
        return true;
      },
    });
    const h = harness({ chat, llm: new FakeLlmProvider({ defaultScript: { tokens: ['a'], failure: { error: new Error('x'), afterTokens: 1 } } }) });
    const originalFail = h.buffer.fail.bind(h.buffer);
    vi.spyOn(h.buffer, 'fail').mockImplementation((id, failure) => {
      order.push('buffer.error');
      return originalFail(id, failure);
    });

    begin(h);
    await h.runner.whenIdle();

    expect(order).toEqual(['persisted', 'buffer.error']);
  });

  it('완료 저장이 예외를 던지면 부분(전체) 내용으로 실패 처리하고 internal 오류 이벤트를 보낸다', async () => {
    const chat = fakeChat({ completeGeneration: () => Promise.reject(new Error(`${SENTINEL}-db-detail`)) });
    const h = harness({ chat, llm: new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b'] } }) });

    const { generationId, job } = begin(h);
    await h.runner.whenIdle();

    expect(h.chat.failGeneration).toHaveBeenCalledWith({ sessionId: job.sessionId, assistantMessageId: job.assistantMessageId, content: 'ab', errorCode: 'internal' });
    expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'error', code: 'internal' });
  });

  it('실패 저장마저 예외를 던져도 러너는 끝나고 오류 이벤트는 나간다 (원인 내용은 로그에 없다)', async () => {
    const chat = fakeChat({ failGeneration: () => Promise.reject(new Error(`${SENTINEL}-db-detail`)) });
    const h = harness({ chat, llm: new FakeLlmProvider({ defaultScript: { tokens: [], failure: { error: new Error('x'), afterTokens: 0 } } }) });

    const { generationId } = begin(h);
    await h.runner.whenIdle();

    expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'error', code: 'internal' });
    expect(JSON.stringify(h.lines)).not.toContain(SENTINEL);
    expect(h.runner.runningCount).toBe(0);
  });

  it('실패 후에도 레지스트리 예약이 해제된다 (다음 전송이 영구 409가 되지 않는다)', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: [], failure: { error: new Error('x'), afterTokens: 0 } } }) });

    const { assistantMessageId } = begin(h);
    await h.runner.whenIdle();

    expect(h.registry.isLive(assistantMessageId)).toBe(false);
  });
});

describe('제한 시간 (fake timers, AC13)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('첫 토큰이 START 시간 안에 오지 않으면 timeout: LLM 신호가 GenerationTimeoutError(first_token)로 중단되고 빈 부분 응답이 failed로 저장된다', async () => {
    const llm = new FakeLlmProvider({ defaultScript: { tokens: ['never'], gate: new Promise<void>(() => undefined) } });
    const h = harness({ llm });

    const { generationId, job } = begin(h);
    await vi.advanceTimersByTimeAsync(999);
    expect(h.chat.failGeneration).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await h.runner.whenIdle();

    expect(h.chat.failGeneration).toHaveBeenCalledWith({ sessionId: job.sessionId, assistantMessageId: job.assistantMessageId, content: '', errorCode: 'timeout' });
    const reason: unknown = h.llm.chatCalls[0]?.signal.reason;
    expect(reason).toBeInstanceOf(GenerationTimeoutError);
    expect(reason).toMatchObject({ phase: 'first_token' });
    const events = await eventsOf(h, generationId);
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'timeout', message: '응답 시간이 초과되었습니다.' });
  });

  it('토큰 사이 간격이 IDLE 시간을 넘으면 timeout: 받은 부분 응답이 저장된다', async () => {
    const llm = new FakeLlmProvider({
      defaultScript: { tokens: ['앞', '부분', '뒤'], holdAfterTokens: { afterTokens: 2, release: new Promise<void>(() => undefined) } },
    });
    const h = harness({ llm });

    const { generationId, job } = begin(h);
    await vi.advanceTimersByTimeAsync(1000);
    await h.runner.whenIdle();

    expect(h.chat.failGeneration).toHaveBeenCalledWith({ sessionId: job.sessionId, assistantMessageId: job.assistantMessageId, content: '앞부분', errorCode: 'timeout' });
    expect(h.llm.chatCalls[0]?.signal.reason).toMatchObject({ phase: 'idle' });
    expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'error', code: 'timeout' });
  });

  it('유휴 타이머는 청크마다 다시 시작한다: 간격이 IDLE보다 짧으면 전체 시간이 길어도 완료된다', async () => {
    const llm = new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b', 'c', 'd'], tokenDelayMs: 600 } });
    const h = harness({ llm });

    const { generationId } = begin(h);
    await vi.advanceTimersByTimeAsync(600 * 4 + 10);
    await h.runner.whenIdle();

    expect(h.chat.completeGeneration).toHaveBeenCalledWith(expect.objectContaining({ content: 'abcd' }));
    expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'done' });
  });

  it('시작 제한은 첫 청크에서 끝난다: 첫 토큰이 START 직전에 와도 이후에는 IDLE 기준이다', async () => {
    const llm = new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b'], tokenDelayMs: 900 } });
    const h = harness({ llm, env: { GENERATION_START_TIMEOUT_MS: '1000', GENERATION_IDLE_TIMEOUT_MS: '1000' } });

    begin(h);
    await vi.advanceTimersByTimeAsync(900 * 2 + 10);
    await h.runner.whenIdle();

    expect(h.chat.failGeneration).not.toHaveBeenCalled();
    expect(h.chat.completeGeneration).toHaveBeenCalledTimes(1);
  });

  it('모델 완료 뒤에는 타이머가 남지 않는다 (done 이후 시간이 흘러도 중단되지 않는다)', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: ['a'] } }) });

    begin(h);
    await h.runner.whenIdle();
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(h.llm.chatCalls[0]?.signal.aborted).toBe(false);
    // 보관 타이머(60초)만 남을 수 있고, 생성 제한 타이머는 없다
    expect(h.chat.failGeneration).not.toHaveBeenCalled();
  });
});

describe('구독자와 무관한 실행 (AC15)', () => {
  it('모든 구독자의 연결이 끊겨도 LLM 호출을 중단하지 않고 끝까지 저장한다', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b', 'c'], tokenDelayMs: 20 } }) });
    const { generationId, job } = begin(h);
    const subscriber = new AbortController();
    const reading = (async (): Promise<number> => {
      let seen = 0;
      for await (const event of h.buffer.read(generationId, 0, subscriber.signal)) {
        seen += event.type === 'token' ? 1 : 0;
        subscriber.abort();
      }
      return seen;
    })();

    expect(await reading).toBe(1);
    await h.runner.whenIdle();

    expect(h.llm.chatCalls[0]?.signal.aborted).toBe(false);
    expect(h.chat.completeGeneration).toHaveBeenCalledWith(expect.objectContaining({ content: 'abc', assistantMessageId: job.assistantMessageId }));
    expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'done' });
  });

  it('구독자가 한 번도 없어도 생성이 끝나고 저장된다', async () => {
    const h = harness();

    const { job } = begin(h);
    await h.runner.whenIdle();

    expect(h.chat.completeGeneration).toHaveBeenCalledWith(expect.objectContaining({ assistantMessageId: job.assistantMessageId }));
  });
});

describe('종료와 부팅 (AC16)', () => {
  it('beforeApplicationShutdown: 실행 중인 생성을 interrupted로 실패 처리(부분 응답 저장)하고 SSE를 닫는다', async () => {
    const llm = new FakeLlmProvider({
      defaultScript: { tokens: ['부분', '응답'], holdAfterTokens: { afterTokens: 1, release: new Promise<void>(() => undefined) } },
    });
    const h = harness({ llm });
    const closeAll = vi.spyOn(h.streams, 'closeAll');
    const { generationId, job } = begin(h);
    await vi.waitFor(() => {
      expect(h.llm.chatCalls).toHaveLength(1);
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 20));

    await h.runner.beforeApplicationShutdown();

    expect(h.chat.failGeneration).toHaveBeenCalledWith({ sessionId: job.sessionId, assistantMessageId: job.assistantMessageId, content: '부분', errorCode: 'interrupted' });
    expect(h.llm.chatCalls[0]?.signal.reason).toBeInstanceOf(GenerationShutdownError);
    expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'error', code: 'interrupted', message: '서버가 다시 시작되어 응답이 중단되었습니다.' });
    expect(closeAll).toHaveBeenCalledTimes(1);
    expect(h.runner.runningCount).toBe(0);
  });

  it('실패 저장이 멈춰도 최대 3초 뒤에는 종료 처리가 끝난다 (fake timers)', async () => {
    vi.useFakeTimers();
    try {
      const chat = fakeChat({ failGeneration: () => new Promise<boolean>(() => undefined) });
      const llm = new FakeLlmProvider({ defaultScript: { tokens: [], gate: new Promise<void>(() => undefined) } });
      const h = harness({ chat, llm });
      const closeAll = vi.spyOn(h.streams, 'closeAll');
      begin(h);
      await vi.advanceTimersByTimeAsync(0);

      let done = false;
      const shutdown = h.runner.beforeApplicationShutdown().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(GENERATION_SHUTDOWN_WAIT_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await shutdown;

      expect(done).toBe(true);
      expect(closeAll).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('실행 중인 생성이 없으면 바로 스트림만 닫는다', async () => {
    const h = harness();
    const closeAll = vi.spyOn(h.streams, 'closeAll');

    await h.runner.beforeApplicationShutdown();

    expect(closeAll).toHaveBeenCalledTimes(1);
  });

  it('onApplicationBootstrap: 남은 streaming 행을 정리하고 개수를 로그에 남긴다', async () => {
    const chat = fakeChat({ failOrphanedGenerations: () => Promise.resolve(3) });
    const h = harness({ chat });

    await h.runner.onApplicationBootstrap();

    expect(chat.failOrphanedGenerations).toHaveBeenCalledTimes(1);
    expect(h.lines.find((line) => line['msg'] === 'orphaned generations swept')).toMatchObject({ count: 3, level: 30 });
  });

  it('onApplicationBootstrap: DB 오류는 치명적이지 않다 (경고 로그 한 줄, 오류 이름만)', async () => {
    const chat = fakeChat({ failOrphanedGenerations: () => Promise.reject(new Error(`${SENTINEL}-connection-detail`)) });
    const h = harness({ chat });

    await expect(h.runner.onApplicationBootstrap()).resolves.toBeUndefined();

    const warnings = h.lines.filter((line) => line['msg'] === 'orphaned generation sweep failed');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ level: 40, errName: 'Error' });
    expect(JSON.stringify(h.lines)).not.toContain(SENTINEL);
  });
});

describe('종료 창, NUL 토큰, 실패 저장 재시도 (리뷰 1회차)', () => {
  it('beforeApplicationShutdown 이후(종료 창)에 시작된 러너는 LLM 호출 직후 interrupted로 중단된다', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: ['never'], gate: new Promise<void>(() => undefined) } }) });
    await h.runner.beforeApplicationShutdown();
    expect(h.registry.shuttingDown).toBe(true);

    const { generationId, job } = begin(h);
    await h.runner.whenIdle();

    expect(h.llm.chatCalls[0]?.signal.aborted).toBe(true);
    expect(h.llm.chatCalls[0]?.signal.reason).toBeInstanceOf(GenerationShutdownError);
    expect(h.chat.failGeneration).toHaveBeenCalledWith({ sessionId: job.sessionId, assistantMessageId: job.assistantMessageId, content: '', errorCode: 'interrupted' });
    expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'error', code: 'interrupted' });
    expect(h.chat.completeGeneration).not.toHaveBeenCalled();
  });

  it('beforeApplicationShutdown은 레지스트리의 beginShutdown을 부른다 (종료 중 플래그)', async () => {
    const h = harness();
    const spy = vi.spyOn(h.registry, 'beginShutdown');

    await h.runner.beforeApplicationShutdown();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBeInstanceOf(GenerationShutdownError);
  });

  it('토큰의 NUL(U+0000)은 제거한다: 버퍼(SSE) 텍스트와 저장 내용이 같고 완료로 저장된다', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: ['a\u0000b', '\u0000', 'c\u0000'] } }) });

    const { generationId, job } = begin(h);
    await h.runner.whenIdle();

    const events = await eventsOf(h, generationId);
    const streamed = events.filter((event) => event.type === 'token').map((event) => event.text);
    expect(streamed).toEqual(['ab', 'c']);
    expect(h.chat.completeGeneration).toHaveBeenCalledWith(expect.objectContaining({ content: 'abc', assistantMessageId: job.assistantMessageId }));
    expect(events.at(-1)).toMatchObject({ type: 'done' });
    expect(JSON.stringify(events)).not.toContain('\\u0000');
  });

  it('stripNul: NUL만 지우고 다른 제어 문자·서로게이트 쌍·빈 문자열은 그대로다', () => {
    expect(stripNul('a\u0000b\u0000')).toBe('ab');
    expect(stripNul('\u0000')).toBe('');
    expect(stripNul('줄\n바꿈\t😀')).toBe('줄\n바꿈\t😀');
    expect(stripNul('')).toBe('');
  });

  it('부분 응답 저장이 실패하면 내용을 비워 한 번 더 저장한다 (failed 행이 streaming으로 남지 않게)', async () => {
    let calls = 0;
    const chat = fakeChat({
      failGeneration: () => {
        calls += 1;
        return calls === 1 ? Promise.reject(new Error(`${SENTINEL}-db-detail`)) : Promise.resolve(true);
      },
    });
    const h = harness({ chat, llm: new FakeLlmProvider({ defaultScript: { tokens: ['부분', '응답'], failure: { error: new Error('x'), afterTokens: 2 } } }) });

    const { generationId, job } = begin(h);
    await h.runner.whenIdle();

    expect(h.chat.failGeneration).toHaveBeenCalledTimes(2);
    expect(h.chat.failGeneration).toHaveBeenNthCalledWith(1, { sessionId: job.sessionId, assistantMessageId: job.assistantMessageId, content: '부분응답', errorCode: 'internal' });
    expect(h.chat.failGeneration).toHaveBeenNthCalledWith(2, { sessionId: job.sessionId, assistantMessageId: job.assistantMessageId, content: '', errorCode: 'internal' });
    const persistWarnings = h.lines.filter((line) => line['msg'] === 'failed to persist generation failure');
    expect(persistWarnings).toHaveLength(1);
    expect(persistWarnings[0]).toMatchObject({ level: 40, errName: 'Error', withPartial: true, generationId });
    expect(JSON.stringify(h.lines)).not.toContain(SENTINEL);
    expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'error', code: 'internal' });
  });

  it('재시도도 실패하면 경고 둘을 남기고 오류 이벤트는 그대로 나간다 (러너가 죽지 않는다)', async () => {
    const chat = fakeChat({ failGeneration: () => Promise.reject(new Error(`${SENTINEL}-db-detail`)) });
    const h = harness({ chat, llm: new FakeLlmProvider({ defaultScript: { tokens: ['부분'], failure: { error: new Error('x'), afterTokens: 1 } } }) });

    const { generationId } = begin(h);
    await h.runner.whenIdle();

    expect(h.chat.failGeneration).toHaveBeenCalledTimes(2);
    const persistWarnings = h.lines.filter((line) => line['msg'] === 'failed to persist generation failure');
    expect(persistWarnings.map((line) => line['withPartial'])).toEqual([true, false]);
    expect((await eventsOf(h, generationId)).at(-1)).toMatchObject({ type: 'error', code: 'internal' });
    expect(h.runner.runningCount).toBe(0);
  });

  it('부분 응답이 비어 있으면 재시도 없이 한 번만 저장을 시도한다', async () => {
    const chat = fakeChat({ failGeneration: () => Promise.reject(new Error('x')) });
    const h = harness({ chat, llm: new FakeLlmProvider({ defaultScript: { tokens: [], failure: { error: new Error('x'), afterTokens: 0 } } }) });

    begin(h);
    await h.runner.whenIdle();

    expect(h.chat.failGeneration).toHaveBeenCalledTimes(1);
  });
});

describe('한 줄 로그 (AC17)', () => {
  it('생성마다 정확히 한 줄 "generation finished"를 남기고 숫자·ID·열거값만 담는다', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: [`${SENTINEL}-token`, 'b'] } }) });

    const { generationId, sessionId } = begin(h);
    await h.runner.whenIdle();

    const logs = finishedLogs(h);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      level: 30,
      generationId,
      sessionId,
      profileId: 'qwen3-8b',
      outcome: 'complete',
      finishReason: 'stop',
      includedCount: 1,
      excludedCount: 0,
      estimateMethod: 'heuristic',
      tokenizerMatchesProfile: false,
      contextReadMs: 4,
      contextBuildMs: 1,
    });
    expect(typeof logs[0]?.['totalMs']).toBe('number');
    expect(typeof logs[0]?.['firstTokenMs']).toBe('number');
  });

  it('성공·실패 어느 경우에도 캐릭터/페르소나/사용자/모델 텍스트와 오류 내용이 로그 어디에도 없다 (sentinel)', async () => {
    const ok = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: [`${SENTINEL}-token`] } }) });
    const failing = harness({
      llm: new FakeLlmProvider({ defaultScript: { tokens: [`${SENTINEL}-partial`], failure: { error: new Error(`${SENTINEL}-error-body`), afterTokens: 1 } } }),
    });

    begin(ok);
    await ok.runner.whenIdle();
    begin(failing);
    await failing.runner.whenIdle();

    expect(JSON.stringify(ok.lines)).not.toContain(SENTINEL);
    expect(JSON.stringify(failing.lines)).not.toContain(SENTINEL);
    expect(finishedLogs(failing)[0]).toMatchObject({ outcome: 'internal', finishReason: null, promptEvalCount: null });
  });

  it('실패한 생성도 한 줄만 남고 outcome에 오류 코드가 들어간다', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: [], failure: { error: new LlmChatError({ kind: 'connection' }), afterTokens: 0 } } }) });

    begin(h);
    await h.runner.whenIdle();

    const logs = finishedLogs(h);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ outcome: 'ollama_unavailable', firstTokenMs: null });
  });

  it('일반 실패의 경고 로그는 generationId와 오류 이름만 담는다', async () => {
    const h = harness({ llm: new FakeLlmProvider({ defaultScript: { tokens: [], failure: { error: new TypeError(`${SENTINEL}-x`), afterTokens: 0 } } }) });

    const { generationId } = begin(h);
    await h.runner.whenIdle();

    const warning = h.lines.find((line) => line['msg'] === 'generation failed');
    expect(warning).toMatchObject({ level: 40, generationId, errName: 'TypeError' });
    expect(Object.keys(warning ?? {}).sort()).toEqual(['context', 'errName', 'generationId', 'level', 'msg', 'time']);
  });
});
