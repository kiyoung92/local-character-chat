import { randomUUID } from 'node:crypto';

import { FakeLlmProvider } from '@lcc/testing';
import { API_ERROR_CODES, ApiErrorSchema, GenerationMetaEventSchema, GenerationTokenEventSchema, LOCAL_USER_ID, ModelProfileIdSchema, SendMessageResponseSchema, SessionIdSchema, newMessageId } from '@lcc/shared';
import type { MessageId } from '@lcc/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SHUTTING_DOWN_MESSAGE } from '../src/chat/generation-registry.js';
import { GenerationShutdownError } from '../src/chat/generation-runner.js';
import {
  CONTEXT_OVERFLOW_MESSAGE,
  GENERATION_IN_PROGRESS_MESSAGE,
  IDEMPOTENCY_KEY_REUSED_MESSAGE,
  LEAF_CHANGED_MESSAGE,
  MODEL_NOT_AVAILABLE_MESSAGE,
  sendRequestHash,
} from '../src/chat/chat.service.js';
import {
  QWEN,
  closeChatApp,
  contextSource,
  createChatApp,
  deferred,
  fakeChatRepository,
  fakeSessionRepository,
  frameData,
  messageRecord,
  openSse,
  parseSseFrames,
  sendHeaders,
  streamingMessage,
} from './chat-support.js';
import type { ChatApp, ChatMock, SessionsMock } from './chat-support.js';

// POST /api/sessions/:id/messages 와 GET /api/generations/:id/stream (DB 없음: 가짜 저장소 + FakeLlmProvider).
// 검증 순서, 오류 우선순위, 멱등 재응답, mutation guard/Host 허용 목록, SSE 헤더와 재생을 확인한다 (AC2, AC5, AC6, AC10, AC14, AC20)

const apps: ChatApp[] = [];

async function setup(
  options: {
    readonly sessions?: SessionsMock;
    readonly chat?: ChatMock;
    readonly llm?: FakeLlmProvider;
    readonly listen?: boolean;
    readonly env?: Record<string, string>;
  } = {},
): Promise<{ readonly chatApp: ChatApp; readonly sessions: SessionsMock; readonly chat: ChatMock; readonly llm: FakeLlmProvider }> {
  const sessions = options.sessions ?? fakeSessionRepository();
  const chat = options.chat ?? fakeChatRepository();
  const llm = options.llm ?? new FakeLlmProvider({ defaultScript: { tokens: ['안', '녕'] } });
  const chatApp = await createChatApp({ sessions, chat, llm, ...(options.listen === undefined ? {} : { listen: options.listen }), ...(options.env === undefined ? {} : { env: options.env }) });
  apps.push(chatApp);
  return { chatApp, sessions, chat, llm };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((chatApp) => closeChatApp(chatApp)));
});

const SESSION_PATH = (id: string): string => `/api/sessions/${id}/messages`;
const SESSION_ID = randomUUID();

function post(chatApp: ChatApp, payload: unknown, options: { readonly key?: string | null; readonly id?: string; readonly headers?: Record<string, string> } = {}) {
  return chatApp.app.inject({
    method: 'POST',
    url: SESSION_PATH(options.id ?? SESSION_ID),
    headers: options.headers ?? sendHeaders(chatApp, options.key === undefined ? 'example-key-0001' : options.key),
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

function errorOf(body: string) {
  return ApiErrorSchema.parse(JSON.parse(body)).error;
}

function expectNothingHappened(sessions: SessionsMock, chat: ChatMock, llm: FakeLlmProvider): void {
  expect(sessions.getChatContextSource).not.toHaveBeenCalled();
  expect(chat.findIdempotency).not.toHaveBeenCalled();
  expect(chat.sendMessage).not.toHaveBeenCalled();
  expect(llm.chatCalls).toHaveLength(0);
}

describe('Idempotency-Key 검증 (AC2)', () => {
  it('헤더가 없으면 400 VALIDATION_FAILED, details 경로 headers.idempotency-key이고 아무것도 읽거나 쓰지 않는다', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await post(chatApp, { content: '안녕' }, { key: null });

    expect(response.statusCode).toBe(400);
    const error = errorOf(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path: 'headers.idempotency-key', message: 'Idempotency-Key 헤더가 필요합니다.' }]);
    expectNothingHappened(sessions, chat, llm);
  });

  it.each([
    ['7자', 'a'.repeat(7)],
    ['129자', 'a'.repeat(129)],
    ['공백 포함', 'example key 01'],
    ['슬래시 포함', 'example/key/01'],
    ['한글', '예시키예시키예시키예시키'],
    ['빈 문자열', ''],
  ])('형식에 맞지 않는 키(%s)는 400이다', async (_label, key) => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await post(chatApp, { content: '안녕' }, { key });

    expect(response.statusCode).toBe(400);
    expect(errorOf(response.body).details?.[0]?.path).toBe('headers.idempotency-key');
    expectNothingHappened(sessions, chat, llm);
  });

  it('같은 헤더를 두 번 보내면(Node가 ", "로 이어 붙임) 형식 검사에서 400이다', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await chatApp.app.inject({
      method: 'POST',
      url: SESSION_PATH(SESSION_ID),
      headers: { ...sendHeaders(chatApp, null), 'idempotency-key': ['example-key-0001', 'example-key-0002'] },
      payload: JSON.stringify({ content: '안녕' }),
    });

    expect(response.statusCode).toBe(400);
    expectNothingHappened(sessions, chat, llm);
  });

  it('8자와 128자, UUID, 허용 문자(. _ : -)는 통과한다', async () => {
    const { chatApp } = await setup();

    for (const key of ['a'.repeat(8), 'b'.repeat(128), randomUUID(), 'example.key_1:2-3']) {
      const response = await post(chatApp, { content: '안녕' }, { key });
      expect(response.statusCode, key).toBe(202);
      // 같은 세션에서 연속으로 만들면 생성 중이라 409가 될 수 있으므로 실행을 기다린다
      await chatApp.runner.whenIdle();
    }
  });

  it('헤더·본문·:id가 동시에 잘못돼도 400 VALIDATION_FAILED 하나로 응답하고 아무것도 읽거나 쓰지 않는다 (보고되는 첫 오류의 순서는 계약이 아니다)', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await post(chatApp, { content: '' }, { key: null, id: 'not-a-uuid' });

    expect(response.statusCode).toBe(400);
    const error = errorOf(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toHaveLength(1);
    expectNothingHappened(sessions, chat, llm);
  });

  it('세 입력 중 하나만 잘못되면 그 입력의 경로가 보고된다 (헤더 / 본문 / :id)', async () => {
    const { chatApp } = await setup();

    const header = await post(chatApp, { content: '안녕' }, { key: null });
    const body = await post(chatApp, { content: '' });
    const id = await post(chatApp, { content: '안녕' }, { id: 'not-a-uuid' });

    expect(errorOf(header.body).details?.map((detail) => detail.path)).toEqual(['headers.idempotency-key']);
    expect(errorOf(body.body).details?.map((detail) => detail.path)).toEqual(['content']);
    expect(errorOf(id.body).details?.map((detail) => detail.path)).toEqual(['']);
  });

  it('키 값은 오류 응답에 되돌려 주지 않는다', async () => {
    const { chatApp } = await setup();
    const secret = 'example-secret-key-value!';

    const response = await post(chatApp, { content: '안녕' }, { key: secret });

    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain(secret);
  });
});

describe('본문 검증 (AC5)', () => {
  it.each([
    ['빈 문자열', { content: '' }, '메시지를 입력하세요.'],
    ['공백만', { content: '   \n\t ' }, '메시지를 입력하세요.'],
    ['10,001자', { content: 'a'.repeat(10_001) }, '메시지는 10000자 이하로 입력하세요.'],
    ['NUL', JSON.stringify({ content: 'a\u0000b' }), '사용할 수 없는 문자가 포함되어 있습니다.'],
    ['짝 없는 서로게이트', '{"content":"a\\ud800b"}', '사용할 수 없는 문자가 포함되어 있습니다.'],
    ['content가 숫자', { content: 1 }, '메시지는 문자열이어야 합니다.'],
  ])('%s는 400 VALIDATION_FAILED(path content)이고 한국어 메시지다. 아무것도 읽거나 쓰지 않는다', async (_label, payload, message) => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await post(chatApp, payload);

    expect(response.statusCode).toBe(400);
    const error = errorOf(response.body);
    expect(error.code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path: 'content', message }]);
    expectNothingHappened(sessions, chat, llm);
  });

  it.each([
    ['알 수 없는 키', { content: '안녕', extra: true }],
    ['content 없음', {}],
    ['빈 배열', []],
    ['null', 'null'],
  ])('%s는 400이고 저장소를 호출하지 않는다', async (_label, payload) => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await post(chatApp, payload);

    expect(response.statusCode).toBe(400);
    expect(errorOf(response.body).code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
    expectNothingHappened(sessions, chat, llm);
  });

  it('깨진 JSON도 400이다', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await post(chatApp, '{"content":');

    expect(response.statusCode).toBe(400);
    expectNothingHappened(sessions, chat, llm);
  });

  it('정확히 10,000자는 통과한다', async () => {
    const { chatApp } = await setup();

    const response = await post(chatApp, { content: 'a'.repeat(10_000) });

    expect(response.statusCode).toBe(202);
  });

  it('앞뒤 공백과 개행은 지우지 않고 원문 그대로 저장소에 넘긴다 (verbatim)', async () => {
    const { chatApp, chat } = await setup();
    const content = '  앞 공백, 개행\n그리고 뒤 공백  ';

    const response = await post(chatApp, { content });

    expect(response.statusCode).toBe(202);
    expect(chat.sendMessage).toHaveBeenCalledTimes(1);
    expect(chat.sendMessage.mock.calls[0]?.[1]).toMatchObject({ content, requestHash: sendRequestHash(sessionIdOf(SESSION_ID), content) });
  });

  it('잘못된 세션 ID는 400이고 읽기/쓰기가 없다', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await post(chatApp, { content: '안녕' }, { id: 'not-a-uuid' });

    expect(response.statusCode).toBe(400);
    expectNothingHappened(sessions, chat, llm);
  });

  it('본문이 4 MiB를 넘으면 413이다 (저장소 호출 없음)', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await post(chatApp, JSON.stringify({ content: 'a'.repeat(4 * 1024 * 1024 + 10) }));

    expect(response.statusCode).toBe(413);
    expectNothingHappened(sessions, chat, llm);
  });
});

describe('세션 없음 (AC6)', () => {
  it('보이지 않는 대화는 404 NOT_FOUND "Session not found"이고 키 조회/쓰기/LLM 호출이 없다', async () => {
    const sessions = fakeSessionRepository(() => undefined);
    const { chatApp, chat, llm } = await setup({ sessions });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(404);
    expect(errorOf(response.body)).toEqual({ code: 'NOT_FOUND', message: 'Session not found' });
    expect(chat.findIdempotency).not.toHaveBeenCalled();
    expect(chat.sendMessage).not.toHaveBeenCalled();
    expect(llm.chatCalls).toHaveLength(0);
  });

  it('트랜잭션 안에서 not_found가 되어도(그 사이 삭제) 404이고 레지스트리 예약이 풀린다', async () => {
    const chat = fakeChatRepository({ sendMessage: () => Promise.resolve({ kind: 'not_found' }) });
    const { chatApp } = await setup({ chat });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(404);
    expect(errorOf(response.body).message).toBe('Session not found');
    expect(chatApp.registry.size).toBe(0);
  });
});

describe('202 시작 (AC1, AC9)', () => {
  it('202와 세 ID를 돌려주고 generationId는 assistantMessageId와 같다', async () => {
    const { chatApp, chat } = await setup();

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(202);
    const body = SendMessageResponseSchema.parse(JSON.parse(response.body));
    expect(body.generationId).toBe(body.assistantMessageId);
    const data = chat.sendMessage.mock.calls[0]?.[1];
    expect(data).toMatchObject({ userMessageId: body.userMessageId, assistantMessageId: body.assistantMessageId, idempotencyKey: 'example-key-0001', content: '안녕' });
    expect(chat.sendMessage.mock.calls[0]?.[0]).toBe(LOCAL_USER_ID);
    // 사용자 메시지 ID가 assistant보다 먼저 발급된다 (UUIDv7)
    expect(body.userMessageId < body.assistantMessageId).toBe(true);
    await chatApp.runner.whenIdle();
  });

  it('컨텍스트 스냅샷의 활성 리프와 모델을 트랜잭션에 넘겨 재검증하게 한다', async () => {
    const greeting = messageRecord();
    const source = contextSource({ activeLeafId: greeting.id, activePath: [greeting], modelProfileId: ModelProfileIdSchema.parse('mistral-nemo-12b') });
    const { chatApp, chat } = await setup({ sessions: fakeSessionRepository(() => source) });

    await post(chatApp, { content: '안녕' });
    await chatApp.runner.whenIdle();

    expect(chat.sendMessage.mock.calls[0]?.[1]).toMatchObject({ expectedLeafId: greeting.id, expectedModelProfileId: 'mistral-nemo-12b' });
  });

  it('리프가 없는 대화(빈 첫 인사)는 expectedLeafId null로 보낸다', async () => {
    const source = contextSource({ activeLeafId: null, activePath: [] });
    const { chatApp, chat } = await setup({ sessions: fakeSessionRepository(() => source) });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(202);
    expect(chat.sendMessage.mock.calls[0]?.[1].expectedLeafId).toBeNull();
    await chatApp.runner.whenIdle();
  });

  it('202 직후 러너가 시작되어 LLM을 정확히 한 번 호출하고 완료를 저장한다', async () => {
    const { chatApp, chat, llm } = await setup();

    const response = await post(chatApp, { content: '안녕' });
    await chatApp.runner.whenIdle();

    expect(llm.chatCalls).toHaveLength(1);
    expect(chat.completeGeneration).toHaveBeenCalledWith(expect.objectContaining({ content: '안녕', assistantMessageId: SendMessageResponseSchema.parse(JSON.parse(response.body)).assistantMessageId }));
  });
});

describe('멱등 재응답과 키 재사용 (AC3, AC4)', () => {
  it('같은 키·세션·내용이면 200과 저장된 ID를 돌려주고 새 쓰기/LLM 호출이 없다', async () => {
    const stored = { userMessageId: newMessageId(), assistantMessageId: newMessageId() };
    const chat = fakeChatRepository({
      findIdempotency: () => Promise.resolve({ ...stored, sessionId: sessionIdOf(SESSION_ID), requestHash: sendRequestHash(sessionIdOf(SESSION_ID), '안녕') }),
    });
    const { chatApp, llm } = await setup({ chat });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(200);
    expect(SendMessageResponseSchema.parse(JSON.parse(response.body))).toEqual({ generationId: stored.assistantMessageId, ...stored });
    expect(chat.sendMessage).not.toHaveBeenCalled();
    expect(llm.chatCalls).toHaveLength(0);
    expect(chatApp.registry.size).toBe(0);
  });

  it('같은 키·다른 내용은 422 IDEMPOTENCY_KEY_REUSED이고 쓰기/LLM 호출이 없다', async () => {
    const chat = fakeChatRepository({
      findIdempotency: () => Promise.resolve({ userMessageId: newMessageId(), assistantMessageId: newMessageId(), sessionId: sessionIdOf(SESSION_ID), requestHash: sendRequestHash(sessionIdOf(SESSION_ID), '원래 내용') }),
    });
    const { chatApp, llm } = await setup({ chat });

    const response = await post(chatApp, { content: '다른 내용' });

    expect(response.statusCode).toBe(422);
    expect(errorOf(response.body)).toEqual({ code: 'IDEMPOTENCY_KEY_REUSED', message: IDEMPOTENCY_KEY_REUSED_MESSAGE });
    expect(chat.sendMessage).not.toHaveBeenCalled();
    expect(llm.chatCalls).toHaveLength(0);
  });

  it('같은 키·같은 내용이라도 다른 세션이면 422다', async () => {
    const otherSession = sessionIdOf(randomUUID());
    const chat = fakeChatRepository({
      findIdempotency: () => Promise.resolve({ userMessageId: newMessageId(), assistantMessageId: newMessageId(), sessionId: otherSession, requestHash: sendRequestHash(otherSession, '안녕') }),
    });
    const { chatApp } = await setup({ chat });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(422);
    expect(errorOf(response.body).code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('트랜잭션 결과 replayed는 200, key_reused는 422이고 예약이 풀린다', async () => {
    const ids = { userMessageId: newMessageId(), assistantMessageId: newMessageId() };
    const replayed = await setup({ chat: fakeChatRepository({ sendMessage: () => Promise.resolve({ kind: 'replayed', ids }) }) });
    const reused = await setup({ chat: fakeChatRepository({ sendMessage: () => Promise.resolve({ kind: 'key_reused' }) }) });

    const first = await post(replayed.chatApp, { content: '안녕' });
    const second = await post(reused.chatApp, { content: '안녕' });

    expect(first.statusCode).toBe(200);
    expect(SendMessageResponseSchema.parse(JSON.parse(first.body)).assistantMessageId).toBe(ids.assistantMessageId);
    expect(second.statusCode).toBe(422);
    expect(replayed.chatApp.registry.size).toBe(0);
    expect(reused.chatApp.registry.size).toBe(0);
    expect(replayed.llm.chatCalls).toHaveLength(0);
  });

  it('재응답(200)은 세션 컨텍스트를 읽은 뒤에만 가능하다: 세션이 없으면 키가 있어도 404가 우선한다', async () => {
    const chat = fakeChatRepository({
      findIdempotency: () => Promise.resolve({ userMessageId: newMessageId(), assistantMessageId: newMessageId(), sessionId: sessionIdOf(SESSION_ID), requestHash: sendRequestHash(sessionIdOf(SESSION_ID), '안녕') }),
    });
    const { chatApp } = await setup({ chat, sessions: fakeSessionRepository(() => undefined) });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(404);
  });
});

describe('오류 우선순위 (404 → 200/422 키 → 409 생성 중 → 422 모델 → 422 컨텍스트 → 409 변경)', () => {
  function liveStreamingSource(): { readonly source: ReturnType<typeof contextSource>; readonly leafId: MessageId } {
    const leaf = streamingMessage(null);
    return { source: contextSource({ activeLeafId: leaf.id, activePath: [leaf] }), leafId: leaf.id };
  }

  it('생성 중인 리프(살아 있음)에 새 키로 보내면 409 GENERATION_IN_PROGRESS이고 쓰기/LLM 호출이 없다', async () => {
    const { source, leafId } = liveStreamingSource();
    const { chatApp, chat, llm } = await setup({ sessions: fakeSessionRepository(() => source) });
    chatApp.registry.reserve(leafId);

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(409);
    expect(errorOf(response.body)).toEqual({ code: 'GENERATION_IN_PROGRESS', message: GENERATION_IN_PROGRESS_MESSAGE });
    expect(chat.sendMessage).not.toHaveBeenCalled();
    expect(llm.chatCalls).toHaveLength(0);
  });

  it('같은 상황에서 같은 키·같은 내용의 재전송은 409가 아니라 200이다 (키 판정이 먼저)', async () => {
    const { source, leafId } = liveStreamingSource();
    const stored = { userMessageId: newMessageId(), assistantMessageId: newMessageId() };
    const chat = fakeChatRepository({
      findIdempotency: () => Promise.resolve({ ...stored, sessionId: sessionIdOf(SESSION_ID), requestHash: sendRequestHash(sessionIdOf(SESSION_ID), '안녕') }),
    });
    const { chatApp } = await setup({ chat, sessions: fakeSessionRepository(() => source) });
    chatApp.registry.reserve(leafId);

    const same = await post(chatApp, { content: '안녕' });
    const different = await post(chatApp, { content: '다른 내용' });

    expect(same.statusCode).toBe(200);
    expect(different.statusCode).toBe(422);
  });

  it('streaming이지만 이 프로세스에 러너가 없는 리프(주인 없음)는 409가 아니다: 트랜잭션까지 간다', async () => {
    const { source } = liveStreamingSource();
    const { chatApp, chat } = await setup({ sessions: fakeSessionRepository(() => source) });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(202);
    expect(chat.sendMessage).toHaveBeenCalledTimes(1);
    await chatApp.runner.whenIdle();
  });

  it('생성 중 409가 모델 없음 422보다 먼저다', async () => {
    const { source, leafId } = liveStreamingSource();
    const unknown = contextSource({ ...source, modelProfileId: ModelProfileIdSchema.parse('no-such-model') });
    const { chatApp } = await setup({ sessions: fakeSessionRepository(() => unknown) });
    chatApp.registry.reserve(leafId);

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(409);
    expect(errorOf(response.body).code).toBe('GENERATION_IN_PROGRESS');
  });

  it('레지스트리에서 사라진 모델(또는 chat이 아닌 프로필)은 422 MODEL_NOT_AVAILABLE이고 쓰기/LLM 호출이 없다', async () => {
    for (const profile of ['no-such-model', 'bge-m3']) {
      const source = contextSource({ modelProfileId: ModelProfileIdSchema.parse(profile) });
      const { chatApp, chat, llm } = await setup({ sessions: fakeSessionRepository(() => source) });

      const response = await post(chatApp, { content: '안녕' });

      expect(response.statusCode, profile).toBe(422);
      expect(errorOf(response.body), profile).toEqual({ code: 'MODEL_NOT_AVAILABLE', message: MODEL_NOT_AVAILABLE_MESSAGE });
      expect(chat.sendMessage).not.toHaveBeenCalled();
      expect(llm.chatCalls).toHaveLength(0);
    }
  });

  it('모델 없음 422가 컨텍스트 초과 422보다 먼저다', async () => {
    const huge = '가'.repeat(20_000);
    const source = contextSource({
      modelProfileId: ModelProfileIdSchema.parse('no-such-model'),
      characterVersion: { ...contextSource().characterVersion, description: huge },
    });
    const { chatApp } = await setup({ sessions: fakeSessionRepository(() => source) });

    const response = await post(chatApp, { content: '안녕' });

    expect(errorOf(response.body).code).toBe('MODEL_NOT_AVAILABLE');
  });

  it('스키마 최대 크기 캐릭터(고정 슬롯이 컨텍스트를 넘음)는 422 CONTEXT_OVERFLOW이고 쓰기/LLM 호출/예약이 없다 (AC10)', async () => {
    const base = contextSource().characterVersion;
    const source = contextSource({
      characterVersion: {
        ...base,
        systemPrompt: '가'.repeat(10_000),
        description: '나'.repeat(20_000),
        personality: '다'.repeat(10_000),
        scenario: '라'.repeat(10_000),
        postHistoryInstructions: '마'.repeat(5_000),
        exampleDialogs: Array.from({ length: 30 }, () => '바'.repeat(10_000)),
      },
    });
    const { chatApp, chat, llm } = await setup({ sessions: fakeSessionRepository(() => source) });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(422);
    expect(errorOf(response.body)).toEqual({ code: 'CONTEXT_OVERFLOW', message: CONTEXT_OVERFLOW_MESSAGE });
    expect(chat.sendMessage).not.toHaveBeenCalled();
    expect(llm.chatCalls).toHaveLength(0);
    expect(chatApp.registry.size).toBe(0);
  });

  it('작은 컨텍스트(8192) 프로필에서 10,000자 메시지도 고정 슬롯 + 메시지가 넘치면 422다', async () => {
    const source = contextSource({
      modelProfileId: ModelProfileIdSchema.parse('mistral-nemo-12b'),
      characterVersion: { ...contextSource().characterVersion, description: '가'.repeat(9_000) },
    });
    const { chatApp, chat } = await setup({ sessions: fakeSessionRepository(() => source) });

    const response = await post(chatApp, { content: '나'.repeat(2_000) });

    expect(response.statusCode).toBe(422);
    expect(errorOf(response.body).code).toBe('CONTEXT_OVERFLOW');
    expect(chat.sendMessage).not.toHaveBeenCalled();
  });

  it('트랜잭션 결과 leaf_changed는 409 CONFLICT(한국어 안내)이고 LLM을 호출하지 않으며 예약이 풀린다', async () => {
    const chat = fakeChatRepository({ sendMessage: () => Promise.resolve({ kind: 'leaf_changed' }) });
    const { chatApp, llm } = await setup({ chat });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(409);
    expect(errorOf(response.body)).toEqual({ code: 'CONFLICT', message: LEAF_CHANGED_MESSAGE });
    expect(llm.chatCalls).toHaveLength(0);
    expect(chatApp.registry.size).toBe(0);
  });

  it('트랜잭션 결과 generation_in_progress도 409 GENERATION_IN_PROGRESS다 (동시 요청 경합)', async () => {
    const chat = fakeChatRepository({ sendMessage: () => Promise.resolve({ kind: 'generation_in_progress' }) });
    const { chatApp, llm } = await setup({ chat });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(409);
    expect(errorOf(response.body).code).toBe('GENERATION_IN_PROGRESS');
    expect(llm.chatCalls).toHaveLength(0);
    expect(chatApp.registry.size).toBe(0);
  });

  it('저장소 예외는 500 INTERNAL이고 내부 메시지를 싣지 않으며 예약이 풀린다', async () => {
    const secret = 'example-internal-marker';
    const chat = fakeChatRepository({ sendMessage: () => Promise.reject(new Error(secret)) });
    const { chatApp, llm } = await setup({ chat });

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain(secret);
    expect(chatApp.registry.size).toBe(0);
    expect(llm.chatCalls).toHaveLength(0);
  });
});

describe('접근 제어 (AC20): Host 허용 목록, mutation guard', () => {
  it('교차 출처(Origin) 요청은 403이고 어떤 저장소·LLM도 호출하지 않는다', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await chatApp.app.inject({
      method: 'POST',
      url: SESSION_PATH(SESSION_ID),
      headers: { ...sendHeaders(chatApp), origin: 'http://evil.example' },
      payload: JSON.stringify({ content: '안녕' }),
    });

    expect(response.statusCode).toBe(403);
    expect(errorOf(response.body).code).toBe(API_ERROR_CODES.FORBIDDEN);
    expectNothingHappened(sessions, chat, llm);
  });

  it('Sec-Fetch-Site: cross-site도 403이다', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await chatApp.app.inject({
      method: 'POST',
      url: SESSION_PATH(SESSION_ID),
      headers: { host: chatApp.host, 'content-type': 'application/json', 'idempotency-key': 'example-key-0001', 'sec-fetch-site': 'cross-site' },
      payload: JSON.stringify({ content: '안녕' }),
    });

    expect(response.statusCode).toBe(403);
    expectNothingHappened(sessions, chat, llm);
  });

  it('JSON이 아닌 본문(text/plain)은 415이고 저장소를 호출하지 않는다', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const response = await chatApp.app.inject({
      method: 'POST',
      url: SESSION_PATH(SESSION_ID),
      headers: { host: chatApp.host, origin: chatApp.origin, 'content-type': 'text/plain', 'idempotency-key': 'example-key-0001' },
      payload: JSON.stringify({ content: '안녕' }),
    });

    expect(response.statusCode).toBe(415);
    expect(errorOf(response.body).code).toBe(API_ERROR_CODES.UNSUPPORTED_MEDIA_TYPE);
    expectNothingHappened(sessions, chat, llm);
  });

  it('허용되지 않은 Host는 421이다 (POST, GET stream 모두)', async () => {
    const { chatApp, sessions, chat, llm } = await setup();

    const postResponse = await chatApp.app.inject({
      method: 'POST',
      url: SESSION_PATH(SESSION_ID),
      headers: { ...sendHeaders(chatApp), host: 'evil.example' },
      payload: JSON.stringify({ content: '안녕' }),
    });
    const getResponse = await chatApp.app.inject({ method: 'GET', url: `/api/generations/${randomUUID()}/stream`, headers: { host: 'evil.example' } });

    expect(postResponse.statusCode).toBe(421);
    expect(getResponse.statusCode).toBe(421);
    expect(errorOf(getResponse.body).code).toBe(API_ERROR_CODES.MISDIRECTED_REQUEST);
    expectNothingHappened(sessions, chat, llm);
  });

  it('Host 421은 node:http로 실제 연결해도 같다 (stream 라우트, CORS 헤더 없음)', async () => {
    const { chatApp } = await setup({ listen: true });

    const connection = await openSse(`${chatApp.baseUrl}/api/generations/${randomUUID()}/stream`, { headers: { host: 'evil.example' } });
    await connection.waitFor(() => false, 300).catch(() => undefined);

    expect(connection.status).toBe(421);
    expect(Object.keys(connection.headers).some((name) => name.startsWith('access-control-'))).toBe(false);
  });
});

describe('종료 창 (503 SERVICE_UNAVAILABLE)', () => {
  it('종료가 시작된 뒤의 POST는 503이고 세션 읽기·쓰기·LLM 호출·러너·예약이 없다', async () => {
    const { chatApp, sessions, chat, llm } = await setup();
    chatApp.registry.beginShutdown(new GenerationShutdownError());

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(503);
    expect(errorOf(response.body)).toEqual({ code: 'SERVICE_UNAVAILABLE', message: SHUTTING_DOWN_MESSAGE });
    expectNothingHappened(sessions, chat, llm);
    expect(chatApp.runner.runningCount).toBe(0);
    expect(chatApp.registry.size).toBe(0);
  });

  it('503은 세션 404보다도 먼저다 (종료 중에는 세션 조회조차 하지 않는다)', async () => {
    const sessions = fakeSessionRepository(() => undefined);
    const { chatApp } = await setup({ sessions });
    chatApp.registry.beginShutdown(new GenerationShutdownError());

    const response = await post(chatApp, { content: '안녕' });

    expect(response.statusCode).toBe(503);
    expect(sessions.getChatContextSource).not.toHaveBeenCalled();
  });

  it('입력 검증 400은 종료 중에도 먼저 보고된다 (503은 서비스 단계)', async () => {
    const { chatApp } = await setup();
    chatApp.registry.beginShutdown(new GenerationShutdownError());

    const response = await post(chatApp, { content: '' });

    expect(response.statusCode).toBe(400);
  });

  it('종료가 시작된 뒤의 GET stream은 503 JSON이다 (진행 중이던 생성의 버퍼가 있어도 새 구독은 받지 않는다)', async () => {
    const { chatApp } = await setup({ listen: true });
    const sent = await post(chatApp, { content: '안녕' });
    const { generationId } = SendMessageResponseSchema.parse(JSON.parse(sent.body));
    await chatApp.runner.whenIdle();
    chatApp.registry.beginShutdown(new GenerationShutdownError());

    const response = await fetch(`${chatApp.baseUrl}/api/generations/${generationId}/stream`);

    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(errorOf(await response.text())).toEqual({ code: 'SERVICE_UNAVAILABLE', message: SHUTTING_DOWN_MESSAGE });
  });

  it('종료 시작 전에 202로 시작한 생성은 종료가 시작되면 interrupted로 실패 처리되고 저장된다', async () => {
    const llm = new FakeLlmProvider({ defaultScript: { tokens: ['부분'], holdAfterTokens: { afterTokens: 1, release: new Promise<void>(() => undefined) } } });
    const { chatApp, chat } = await setup({ llm });
    const sent = await post(chatApp, { content: '안녕' });
    expect(sent.statusCode).toBe(202);
    await vi.waitFor(() => {
      expect(llm.chatCalls).toHaveLength(1);
    });

    await chatApp.runner.beforeApplicationShutdown();

    expect(chat.failGeneration).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'interrupted' }));
  });
});

describe('GET /api/generations/:id/stream', () => {
  it('없는 생성은 404 GENERATION_NOT_FOUND JSON이고 SSE 헤더가 없다', async () => {
    const { chatApp } = await setup({ listen: true });

    const response = await fetch(`${chatApp.baseUrl}/api/generations/${randomUUID()}/stream`);

    expect(response.status).toBe(404);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('content-type')).not.toContain('event-stream');
    expect(errorOf(await response.text())).toEqual({ code: 'GENERATION_NOT_FOUND', message: 'Generation not found' });
  });

  it('잘못된 생성 ID는 400 VALIDATION_FAILED다', async () => {
    const { chatApp } = await setup({ listen: true });

    const response = await fetch(`${chatApp.baseUrl}/api/generations/not-a-uuid/stream`);

    expect(response.status).toBe(400);
    expect(errorOf(await response.text()).code).toBe(API_ERROR_CODES.VALIDATION_FAILED);
  });

  it('Origin 헤더가 있어도 GET은 mutation guard 대상이 아니다 (EventSource/fetch GET 허용) 그리고 CORS 헤더를 붙이지 않는다', async () => {
    const llm = new FakeLlmProvider({ defaultScript: { tokens: ['a'] } });
    const { chatApp } = await setup({ listen: true, llm });
    const sent = await post(chatApp, { content: '안녕' });
    const { generationId } = SendMessageResponseSchema.parse(JSON.parse(sent.body));

    const connection = await openSse(`${chatApp.baseUrl}/api/generations/${generationId}/stream`, { headers: { origin: 'http://evil.example' } });
    await connection.waitFor((text) => text.includes('event: done'));

    expect(connection.status).toBe(200);
    expect(Object.keys(connection.headers).some((name) => name.startsWith('access-control-'))).toBe(false);
  });

  it('POST 202 직후의 GET은 404가 아니다: 버퍼가 202 전에 열린다. 응답은 meta → token → done 순이고 헤더가 맞다', async () => {
    const llm = new FakeLlmProvider({ defaultScript: { tokens: ['안', '녕', '하세요'] } });
    const { chatApp } = await setup({ listen: true, llm });
    const sent = await post(chatApp, { content: '안녕' });
    const ids = SendMessageResponseSchema.parse(JSON.parse(sent.body));

    const connection = await openSse(`${chatApp.baseUrl}/api/generations/${ids.generationId}/stream`);
    await connection.waitFor((text) => text.includes('event: done'));

    expect(connection.status).toBe(200);
    expect(connection.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(connection.headers['cache-control']).toBe('no-cache, no-transform');
    const frames = parseSseFrames(connection.text());
    expect(frames.map((frame) => frame.event)).toEqual(['meta', 'token', 'token', 'token', 'done']);
    const meta = GenerationMetaEventSchema.parse(frameData(frames[0]));
    expect(meta).toMatchObject({
      generationId: ids.generationId,
      userMessageId: ids.userMessageId,
      assistantMessageId: ids.assistantMessageId,
      modelProfileId: QWEN,
      context: { truncated: false, excludedCount: 0 },
    });
    expect(meta.context.firstIncludedMessageId).not.toBeNull();
    expect(frames.slice(1).map((frame) => frame.id)).toEqual(['0', '1', '2', '3']);
    const tokenTexts = frames.filter((frame) => frame.event === 'token').map((frame) => GenerationTokenEventSchema.parse(frameData(frame)).text);
    expect(tokenTexts.join('')).toBe('안녕하세요');
  });

  it('늦은 구독자(생성 완료 뒤)와 중간 구독자, 두 동시 구독자가 같은 meta + 전체 토큰을 받고 Last-Event-ID는 무시된다', async () => {
    const hold = deferred();
    const llm = new FakeLlmProvider({ defaultScript: { tokens: ['a', 'b', 'c'], holdAfterTokens: { afterTokens: 1, release: hold.promise } } });
    const { chatApp } = await setup({ listen: true, llm });
    const sent = await post(chatApp, { content: '안녕' });
    const { generationId } = SendMessageResponseSchema.parse(JSON.parse(sent.body));
    const url = `${chatApp.baseUrl}/api/generations/${generationId}/stream`;

    const early = await openSse(url);
    const middle = await openSse(url);
    await Promise.all([early.waitFor((text) => text.includes('event: token')), middle.waitFor((text) => text.includes('event: token'))]);
    hold.resolve();
    await Promise.all([early.waitFor((text) => text.includes('event: done')), middle.waitFor((text) => text.includes('event: done'))]);
    const late = await openSse(url, { headers: { 'last-event-id': '2' } });
    await late.waitFor((text) => text.includes('event: done'));

    expect(middle.text()).toBe(early.text());
    expect(late.text()).toBe(early.text());
    expect(parseSseFrames(late.text()).map((frame) => frame.event)).toEqual(['meta', 'token', 'token', 'token', 'done']);
  });

  it('11번째 동시 구독자는 429 TOO_MANY_REQUESTS JSON이다 (생성이 계속되는 동안)', async () => {
    const hold = deferred();
    const llm = new FakeLlmProvider({ defaultScript: { tokens: ['a'], gate: hold.promise } });
    const { chatApp } = await setup({ listen: true, llm });
    const sent = await post(chatApp, { content: '안녕' });
    const { generationId } = SendMessageResponseSchema.parse(JSON.parse(sent.body));
    const url = `${chatApp.baseUrl}/api/generations/${generationId}/stream`;
    const held = await Promise.all(Array.from({ length: 10 }, () => openSse(url)));
    await Promise.all(held.map((connection) => connection.waitFor((text) => text.includes('event: meta'))));

    const rejected = await fetch(url);

    expect(rejected.status).toBe(429);
    expect(errorOf(await rejected.text())).toEqual({ code: 'TOO_MANY_REQUESTS', message: 'Too many stream connections' });
    hold.resolve();
    await Promise.all(held.map((connection) => connection.waitFor((text) => text.includes('event: done'))));
  });

  it('SSE에는 meta 이후 Idempotency-Key 값이나 메시지 원문 외의 내부 정보가 없다 (data는 계약 필드뿐)', async () => {
    const llm = new FakeLlmProvider({ defaultScript: { tokens: ['a'] } });
    const { chatApp } = await setup({ listen: true, llm });
    const sent = await post(chatApp, { content: '안녕' }, { key: 'example-secret-key-0001' });
    const { generationId } = SendMessageResponseSchema.parse(JSON.parse(sent.body));

    const connection = await openSse(`${chatApp.baseUrl}/api/generations/${generationId}/stream`);
    await connection.waitFor((text) => text.includes('event: done'));

    expect(connection.text()).not.toContain('example-secret-key-0001');
  });
});

function sessionIdOf(value: string) {
  return SessionIdSchema.parse(value);
}
