import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';

import { LlmChatError, selectableChatProfile } from '@lcc/adapters';
import { createSessionRepository } from '@lcc/db';
import { FakeLlmProvider } from '@lcc/testing';
import { GenerationTokenEventSchema, LOCAL_USER_ID, ModelProfileIdSchema, SendMessageResponseSchema, SessionIdSchema, generationErrorMessage } from '@lcc/shared';
import type { Character, Session } from '@lcc/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildChatContext } from '../../src/chat-context/context-builder.js';
import { ApiDriver, activeLeaf, countRows, errorOf, json, messageRow, resetChatData, settle, startChatDatabase, validatedFrames } from '../chat-int-support.js';
import type { ChatDatabase } from '../chat-int-support.js';
import { appEstimator, appPool, capturedLogs, closeChatApp, createChatApp, deferred, frameData, interceptTransactions, parseSseFrames } from '../chat-support.js';
import type { CapturedLogs, ChatApp } from '../chat-support.js';
import { loadRealModels } from '../support.js';

// 채팅 전송·스트리밍 종단 간 (AC1, AC3~AC13, AC15~AC17): 실제 Postgres + 실제 Nest 앱 + FakeLlmProvider.
// 생성은 POST에서 시작하고 GET stream은 구독만 한다. 모든 문자열은 예시 값이다.

let database: ChatDatabase;
let logs: CapturedLogs;
let chatApp: ChatApp;
let api: ApiDriver;
let llm: FakeLlmProvider;

const SENTINEL = 'example-sentinel-int-4d2b';

async function boot(options: { readonly env?: Record<string, string> } = {}): Promise<void> {
  logs = capturedLogs();
  llm = new FakeLlmProvider({ defaultScript: { tokens: ['안녕', '하세요'] } });
  chatApp = await createChatApp({
    databaseUrl: database.postgres.url,
    llm,
    listen: true,
    logger: logs.logger,
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  api = new ApiDriver(chatApp);
}

beforeAll(async () => {
  database = await startChatDatabase();
  await boot();
});

afterAll(async () => {
  await closeChatApp(chatApp);
  await database.stop();
});

beforeEach(async () => {
  await resetChatData(database.seed);
  llm.chatCalls.length = 0;
  logs.lines.length = 0;
});

afterEach(async () => {
  // 앞 테스트의 생성이 다음 테스트로 새지 않게 한다
  await settle(chatApp);
});

async function newSession(characterOverrides: Record<string, unknown> = {}, sessionOverrides: Record<string, unknown> = {}): Promise<{ readonly character: Character; readonly session: Session }> {
  const character = await api.createCharacter('예시 캐릭터', characterOverrides);
  const session = await api.createSession(character, sessionOverrides);
  return { character, session };
}

function finished(text: string): boolean {
  return text.includes('event: done') || text.includes('event: error');
}

describe('POST 202와 한 트랜잭션의 쓰기 (AC1, AC5)', () => {
  it('202와 ID 세 개, DB 행(user complete 원문 그대로, assistant streaming 빈 내용 → 완료), 리프, last_active_at, 멱등 행', async () => {
    const { session } = await newSession();
    await database.seed.pool.query("UPDATE chat_sessions SET last_active_at = '2020-01-01T00:00:00Z' WHERE id = $1", [session.id]);
    const greetingLeaf = await activeLeaf(database.seed, session.id);
    const content = '  앞뒤 공백과\n개행을 유지한다  ';

    const reply = await api.send(session.id, content, { key: 'example-key-e2e-0001' });

    expect(reply.status).toBe(202);
    const ids = SendMessageResponseSchema.parse(json(reply));
    expect(ids.generationId).toBe(ids.assistantMessageId);
    const user = await messageRow(database.seed, ids.userMessageId);
    expect(user).toMatchObject({ role: 'user', content, status: 'complete', parent_id: greetingLeaf, model_profile_id: null });
    const assistantAtStart = await messageRow(database.seed, ids.assistantMessageId);
    expect(['streaming', 'complete']).toContain(assistantAtStart.status);
    expect(assistantAtStart).toMatchObject({ role: 'assistant', parent_id: ids.userMessageId, model_profile_id: 'qwen3-8b' });
    expect(await activeLeaf(database.seed, session.id)).toBe(ids.assistantMessageId);
    const touched = await database.seed.pool.query<{ advanced: boolean }>("SELECT last_active_at > '2020-01-01T00:00:00Z' AS advanced FROM chat_sessions WHERE id = $1", [session.id]);
    expect(touched.rows[0]?.advanced).toBe(true);
    const key = await database.seed.pool.query('SELECT key, request_hash FROM idempotency_keys WHERE session_id = $1', [session.id]);
    expect(key.rows).toHaveLength(1);
    expect(key.rows[0]).toMatchObject({ key: 'example-key-e2e-0001' });
    await settle(chatApp);
  });

  it('빈 첫 인사 대화(리프 없음)에서도 첫 user 메시지의 parent는 NULL이다', async () => {
    const { session } = await newSession({ greeting: '', alternateGreetings: [] });
    expect(await activeLeaf(database.seed, session.id)).toBeNull();

    const ids = await api.sendOk(session.id, '첫 메시지');
    await settle(chatApp);

    expect((await messageRow(database.seed, ids.userMessageId)).parent_id).toBeNull();
    expect(await countRows(database.seed, 'messages', `session_id = '${session.id}'`)).toBe(2);
  });
});

describe('멱등 재응답, 키 재사용, 20개 동시 요청 (AC3, AC4)', () => {
  it('같은 키·같은 내용의 재전송은 200과 같은 ID를 돌려주고 새 행도 LLM 호출도 없다', async () => {
    const { session } = await newSession();
    const first = await api.send(session.id, '안녕', { key: 'example-key-replay-1' });
    await settle(chatApp);
    const before = await countRows(database.seed, 'messages');

    const second = await api.send(session.id, '안녕', { key: 'example-key-replay-1' });

    expect(first.status).toBe(202);
    expect(second.status).toBe(200);
    expect(json(second)).toEqual(json(first));
    expect(await countRows(database.seed, 'messages')).toBe(before);
    expect(llm.chatCalls).toHaveLength(1);
    expect(await countRows(database.seed, 'idempotency_keys')).toBe(1);
  });

  it('생성이 진행 중일 때의 같은 키 재전송도 409가 아니라 200이다 (네트워크 재시도)', async () => {
    const hold = deferred();
    llm.enqueueScript({ tokens: ['a'], gate: hold.promise });
    const { session } = await newSession();
    const first = await api.send(session.id, '안녕', { key: 'example-key-retry-1' });

    const retry = await api.send(session.id, '안녕', { key: 'example-key-retry-1' });
    hold.resolve();
    await settle(chatApp);

    expect(first.status).toBe(202);
    expect(retry.status).toBe(200);
    expect(json(retry)).toEqual(json(first));
    expect(llm.chatCalls).toHaveLength(1);
  });

  it('같은 키·다른 내용은 422 IDEMPOTENCY_KEY_REUSED이고 새 행이 없다', async () => {
    const { session } = await newSession();
    await api.send(session.id, '원래 내용', { key: 'example-key-reuse-1' });
    await settle(chatApp);
    const before = { messages: await countRows(database.seed, 'messages'), keys: await countRows(database.seed, 'idempotency_keys') };

    const reply = await api.send(session.id, '다른 내용', { key: 'example-key-reuse-1' });

    expect(reply.status).toBe(422);
    expect(errorOf(reply).code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect({ messages: await countRows(database.seed, 'messages'), keys: await countRows(database.seed, 'idempotency_keys') }).toEqual(before);
    expect(llm.chatCalls).toHaveLength(1);
  });

  it('같은 키·다른 대화는 같은 내용이어도 422다', async () => {
    const { session: first } = await newSession();
    const { session: second } = await newSession();
    await api.send(first.id, '안녕', { key: 'example-key-reuse-2' });
    await settle(chatApp);

    const reply = await api.send(second.id, '안녕', { key: 'example-key-reuse-2' });

    expect(reply.status).toBe(422);
    expect(errorOf(reply).code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await countRows(database.seed, 'messages', `session_id = '${second.id}'`)).toBe(1);
  });

  it('같은 키·같은 요청 20개를 동시에 보내면 202는 정확히 하나, 나머지는 같은 ID의 200이고 5xx가 없으며 LLM은 한 번만 호출된다', async () => {
    const hold = deferred();
    llm.enqueueScript({ tokens: ['동시', '요청'], gate: hold.promise });
    const { session } = await newSession();

    const replies = await Promise.all(Array.from({ length: 20 }, () => api.send(session.id, '동시에 20번', { key: 'example-key-concurrent-1' })));
    hold.resolve();
    await settle(chatApp);

    expect(replies.map((reply) => reply.status).filter((status) => status >= 500)).toEqual([]);
    expect(replies.filter((reply) => reply.status === 202)).toHaveLength(1);
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(19);
    const created = SendMessageResponseSchema.parse(json(replies.find((reply) => reply.status === 202) ?? replies[0] ?? { status: 0, body: '{}' }));
    for (const reply of replies) {
      expect(SendMessageResponseSchema.parse(json(reply))).toEqual(created);
    }
    expect(llm.chatCalls).toHaveLength(1);
    expect(await countRows(database.seed, 'messages', `session_id = '${session.id}'`)).toBe(3);
    expect(await countRows(database.seed, 'idempotency_keys')).toBe(1);
  });
});

describe('세션 가시성 (AC6)', () => {
  it('없는 대화, 삭제된 대화, 삭제된 캐릭터의 대화, 다른 소유자의 대화는 404 "Session not found"이고 쓰기/LLM 호출이 없다', async () => {
    const { session: removed } = await newSession();
    await api.chatApp.app.inject({ method: 'DELETE', url: `/api/sessions/${removed.id}`, headers: { host: chatApp.host, origin: chatApp.origin } });
    const { character, session: orphaned } = await newSession();
    await database.seed.pool.query('UPDATE characters SET deleted_at = now() WHERE id = $1', [character.id]);
    const { session: foreign } = await newSession();
    const stranger = await database.seed.pool.query<{ id: string }>("INSERT INTO users (display_name) VALUES ('example-other') RETURNING id");
    await database.seed.pool.query('UPDATE chat_sessions SET owner_id = $2 WHERE id = $1', [foreign.id, stranger.rows[0]?.id]);
    const before = await countRows(database.seed, 'messages');

    for (const id of [randomUUID(), removed.id, orphaned.id, foreign.id]) {
      const reply = await api.send(id, '안녕');
      expect(reply.status, id).toBe(404);
      expect(errorOf(reply)).toEqual({ code: 'NOT_FOUND', message: 'Session not found' });
    }

    expect(await countRows(database.seed, 'messages')).toBe(before);
    expect(await countRows(database.seed, 'idempotency_keys')).toBe(0);
    expect(llm.chatCalls).toHaveLength(0);
  });

  it('잘못된 ID는 400이다', async () => {
    const reply = await api.send('not-a-uuid', '안녕');

    expect(reply.status).toBe(400);
  });
});

describe('생성 중 새 전송: 409와 동시 요청 (AC7)', () => {
  it('생성 중인 대화에 새 키로 보내면 409 GENERATION_IN_PROGRESS이고 쓰기가 없다. 끝나면 다시 보낼 수 있다', async () => {
    const hold = deferred();
    llm.enqueueScript({ tokens: ['a'], gate: hold.promise });
    const { session } = await newSession();
    await api.send(session.id, '첫 번째', { key: 'example-key-busy-0001' });
    const before = await countRows(database.seed, 'messages', `session_id = '${session.id}'`);

    const blocked = await api.send(session.id, '두 번째', { key: 'example-key-busy-0002' });

    expect(blocked.status).toBe(409);
    expect(errorOf(blocked).code).toBe('GENERATION_IN_PROGRESS');
    expect(await countRows(database.seed, 'messages', `session_id = '${session.id}'`)).toBe(before);
    expect(await countRows(database.seed, 'idempotency_keys')).toBe(1);
    hold.resolve();
    await settle(chatApp);
    const next = await api.send(session.id, '세 번째', { key: 'example-key-busy-0003' });
    expect(next.status).toBe(202);
  });

  it('서로 다른 키 두 개를 동시에 보내면 정확히 하나는 202, 하나는 409이고 5xx가 없다 (대화 5개 반복)', async () => {
    for (let round = 0; round < 5; round += 1) {
      const hold = deferred();
      llm.enqueueScript({ tokens: ['a'], gate: hold.promise });
      const { session } = await newSession();

      const replies = await Promise.all([
        api.send(session.id, '동시 A', { key: `example-key-pair-${String(round)}-a` }),
        api.send(session.id, '동시 B', { key: `example-key-pair-${String(round)}-b` }),
      ]);
      hold.resolve();
      await settle(chatApp);

      expect(replies.map((reply) => reply.status).sort(), `round ${String(round)}`).toEqual([202, 409]);
      const rejected = replies.find((reply) => reply.status === 409);
      expect(rejected === undefined ? '' : errorOf(rejected).code).toBe('GENERATION_IN_PROGRESS');
      expect(await countRows(database.seed, 'messages', `session_id = '${session.id}' AND role = 'user'`)).toBe(1);
    }
  });
});

describe('리프·모델 재검증 (AC8)', () => {
  it('컨텍스트를 읽은 뒤 삽입 전에 다른 연결이 활성 리프를 옮기면 409 CONFLICT이고 오래된 부모 아래에 삽입하지 않으며 LLM을 호출하지 않는다', async () => {
    const { session } = await newSession();
    const greeting = await activeLeaf(database.seed, session.id);
    const other = await database.seed.pool.query<{ id: string }>(
      "INSERT INTO messages (id, session_id, parent_id, role, status, content) VALUES (gen_random_uuid(), $1, $2, 'user', 'complete', '다른 곳에서 보낸 메시지') RETURNING id",
      [session.id, greeting],
    );
    const otherId = other.rows[0]?.id ?? '';
    const before = await countRows(database.seed, 'messages');
    let injected = 0;
    const restore = interceptTransactions(appPool(chatApp), async (sql) => {
      if (/for no key update/i.test(sql) && injected === 0) {
        injected += 1;
        await database.seed.pool.query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [session.id, otherId]);
      }
    });

    try {
      const reply = await api.send(session.id, '안녕');

      expect(injected).toBe(1);
      expect(reply.status).toBe(409);
      expect(errorOf(reply).code).toBe('CONFLICT');
    } finally {
      restore();
    }
    expect(await countRows(database.seed, 'messages')).toBe(before);
    expect(await countRows(database.seed, 'idempotency_keys')).toBe(0);
    expect(await activeLeaf(database.seed, session.id)).toBe(otherId);
    expect(llm.chatCalls).toHaveLength(0);
    expect(chatApp.registry.size).toBe(0);
  });

  it('같은 방식으로 모델이 바뀌어도 409 CONFLICT다', async () => {
    const { session } = await newSession();
    let injected = 0;
    const restore = interceptTransactions(appPool(chatApp), async (sql) => {
      if (/for no key update/i.test(sql) && injected === 0) {
        injected += 1;
        await database.seed.pool.query("UPDATE chat_sessions SET model_profile_id = 'mistral-nemo-12b' WHERE id = $1", [session.id]);
      }
    });

    try {
      const reply = await api.send(session.id, '안녕');
      expect(reply.status).toBe(409);
      expect(errorOf(reply).code).toBe('CONFLICT');
    } finally {
      restore();
    }
    expect(llm.chatCalls).toHaveLength(0);
    expect(await countRows(database.seed, 'messages', `session_id = '${session.id}' AND role = 'user'`)).toBe(0);
  });
});

describe('트랜잭션 롤백 (AC1)', () => {
  it('두 번째 메시지 INSERT가 실패하면 500이고 메시지·멱등 행·리프가 모두 그대로이며, 같은 키로 다시 보내면 성공한다', async () => {
    const { session } = await newSession();
    const leafBefore = await activeLeaf(database.seed, session.id);
    const messagesBefore = await countRows(database.seed, 'messages');
    let seen = 0;
    const restore = interceptTransactions(appPool(chatApp), (sql) => {
      if (/insert into "messages"/i.test(sql)) {
        seen += 1;
        if (seen === 2) {
          throw new Error('injected failure');
        }
      }
    });

    try {
      const reply = await api.send(session.id, '안녕', { key: 'example-key-rollback-1' });

      expect(reply.status).toBe(500);
      expect(reply.body).not.toContain('injected failure');
    } finally {
      restore();
    }
    expect(await countRows(database.seed, 'messages')).toBe(messagesBefore);
    expect(await countRows(database.seed, 'idempotency_keys')).toBe(0);
    expect(await activeLeaf(database.seed, session.id)).toBe(leafBefore);
    expect(llm.chatCalls).toHaveLength(0);
    expect(chatApp.registry.size).toBe(0);

    const retry = await api.send(session.id, '안녕', { key: 'example-key-rollback-1' });
    expect(retry.status).toBe(202);
  });
});

describe('컨텍스트 계약 (AC9, AC10)', () => {
  async function expectedMessages(sessionId: string, latest: string) {
    const models = await loadRealModels();
    const profile = selectableChatProfile(models, ModelProfileIdSchema.parse('qwen3-8b'), 'chat');
    if (profile === undefined) {
      throw new Error('profile missing');
    }
    const sessions = createSessionRepository(database.seed.db);
    const source = await sessions.getChatContextSource(LOCAL_USER_ID, SessionIdSchema.parse(sessionId));
    if (!source.ok) {
      throw new Error('source missing');
    }
    const built = buildChatContext({
      characterName: source.value.character.name,
      version: source.value.characterVersion,
      persona: source.value.persona,
      profile,
      history: source.value.activePath,
      latestUserMessage: latest,
      estimator: appEstimator(chatApp),
    });
    if (!built.ok) {
      throw new Error('build failed');
    }
    return built.value.messages;
  }

  it('LLM에 간 messages는 같은 DB 스냅샷의 buildChatContext 결과와 같고(기록은 활성 경로, 새 사용자 메시지는 마지막에 한 번), 모델·numCtx·옵션이 프로필대로다', async () => {
    const { session } = await newSession({}, {});
    await api.sendOk(session.id, '첫 질문');
    await settle(chatApp);
    const expected = await expectedMessages(session.id, '두 번째 질문');

    await api.sendOk(session.id, '두 번째 질문');
    await settle(chatApp);

    expect(llm.chatCalls).toHaveLength(2);
    const request = llm.chatCalls[1]?.request;
    expect(request?.messages).toEqual(expected);
    expect(request?.model).toBe('qwen3:8b');
    expect(request?.numCtx).toBe(16_384);
    expect(request?.options).toEqual({ think: false, temperature: 0.8, topP: 0.9, topK: 20, repeatPenalty: 1.05, maxTokens: 1000 });
    const contents = request?.messages.map((message) => message.content) ?? [];
    expect(contents.filter((content) => content === '두 번째 질문')).toHaveLength(1);
    expect(request?.messages.at(-1)).toEqual({ role: 'user', content: '두 번째 질문' });
    // 기록에는 첫 응답(완료)이 있고, 방금 만든 빈 streaming 응답은 없다
    expect(contents).toContain('안녕하세요');
    expect(request?.messages.filter((message) => message.role === 'assistant').every((message) => message.content !== '')).toBe(true);
  });

  it('페르소나가 있으면 ②가 들어가고 이름은 {{user}} 치환으로만 쓰인다 (스냅샷 일치)', async () => {
    const persona = await api.createPersona('예시사용자', '예시 페르소나 설명');
    const { session } = await newSession({}, { personaId: persona.id });
    const expected = await expectedMessages(session.id, '안녕');

    await api.sendOk(session.id, '안녕');
    await settle(chatApp);

    expect(llm.chatCalls[0]?.request.messages).toEqual(expected);
    expect(JSON.stringify(llm.chatCalls[0]?.request.messages)).toContain('예시 페르소나 설명');
  });

  it('스키마 최대 크기 캐릭터는 422 CONTEXT_OVERFLOW이고 쓰기·멱등 행·LLM 호출이 없다', async () => {
    const { session } = await newSession({
      systemPrompt: '가'.repeat(10_000),
      description: '나'.repeat(20_000),
      personality: '다'.repeat(10_000),
      scenario: '라'.repeat(10_000),
      postHistoryInstructions: '마'.repeat(5_000),
      exampleDialogs: Array.from({ length: 30 }, () => '바'.repeat(10_000)),
    });
    const before = await countRows(database.seed, 'messages');

    const reply = await api.send(session.id, '안녕');

    expect(reply.status).toBe(422);
    expect(errorOf(reply).code).toBe('CONTEXT_OVERFLOW');
    expect(await countRows(database.seed, 'messages')).toBe(before);
    expect(await countRows(database.seed, 'idempotency_keys')).toBe(0);
    expect(llm.chatCalls).toHaveLength(0);
    expect(await activeLeaf(database.seed, session.id)).not.toBeNull();
  });

  it('대화의 모델 프로필이 레지스트리에 없으면 422 MODEL_NOT_AVAILABLE이고 쓰기가 없다 (DB의 값을 직접 바꿔 시뮬레이션)', async () => {
    const { session } = await newSession();
    await database.seed.pool.query("UPDATE chat_sessions SET model_profile_id = 'removed-model' WHERE id = $1", [session.id]);
    const before = await countRows(database.seed, 'messages');

    const reply = await api.send(session.id, '안녕');

    expect(reply.status).toBe(422);
    expect(errorOf(reply).code).toBe('MODEL_NOT_AVAILABLE');
    expect(await countRows(database.seed, 'messages')).toBe(before);
    expect(llm.chatCalls).toHaveLength(0);
  });
});

describe('SSE 스트림: meta, 토큰, 완료 저장 (AC11, AC12)', () => {
  it('meta가 첫 이벤트이고(모든 필드), 토큰은 id 0..n-1, done은 id n이며, 토큰을 이어 붙인 것이 DB 내용·사용량·종료 사유와 같다', async () => {
    llm.enqueueScript({
      tokens: ['안', '녕', '하세요'],
      finishReason: 'length',
      usage: { promptTokens: 321, promptCachedTokens: 8, completionTokens: 3, promptEvalMs: null, evalMs: null, totalMs: null },
    });
    const { session } = await newSession();
    const ids = await api.sendOk(session.id, '안녕');

    const frames = await api.streamFrames(ids.generationId);

    const events = validatedFrames(frames);
    expect(events.map((event) => event.event)).toEqual(['meta', 'token', 'token', 'token', 'done']);
    expect(frames.map((frame) => frame.id)).toEqual([undefined, '0', '1', '2', '3']);
    const meta = events[0];
    expect(meta?.event === 'meta' ? meta.data : undefined).toMatchObject({
      generationId: ids.generationId,
      userMessageId: ids.userMessageId,
      assistantMessageId: ids.assistantMessageId,
      modelProfileId: 'qwen3-8b',
      context: { truncated: false, excludedCount: 0 },
    });
    const text = events.flatMap((event) => (event.event === 'token' ? [event.data.text] : [])).join('');
    expect(text).toBe('안녕하세요');
    expect(events.at(-1)?.event === 'done' ? events.at(-1)?.data : undefined).toEqual({ finishReason: 'length', promptTokens: 321, completionTokens: 3 });
    const row = await messageRow(database.seed, ids.assistantMessageId);
    expect(row).toMatchObject({ status: 'complete', content: text, prompt_tokens: 321, completion_tokens: 3, finish_reason: 'length', error_code: null });
  });

  it('done 프레임을 받은 시점에 DB 행은 이미 complete다 (저장 뒤 done)', async () => {
    const { session } = await newSession();
    const ids = await api.sendOk(session.id, '안녕');
    const connection = await api.stream(ids.generationId);

    await connection.waitFor((text) => text.includes('event: done'));

    expect((await messageRow(database.seed, ids.assistantMessageId)).status).toBe('complete');
  });

  it('늦은 구독자(완료 뒤)도 meta가 첫 이벤트이고 같은 토큰을 처음부터 받는다. 두 구독자는 같은 내용이다', async () => {
    const { session } = await newSession();
    const ids = await api.sendOk(session.id, '안녕');
    const first = await api.streamFrames(ids.generationId);
    await settle(chatApp);

    const second = await api.streamFrames(ids.generationId);
    const third = await api.streamFrames(ids.generationId);

    expect(first[0]?.event).toBe('meta');
    expect(second).toEqual(first);
    expect(third).toEqual(first);
  });

  it('meta.context: 첫 인사만 있는 대화는 firstIncludedMessageId가 그 인사의 ID이고 truncated는 false다', async () => {
    const { session } = await newSession();
    const greetingId = await activeLeaf(database.seed, session.id);
    const ids = await api.sendOk(session.id, '안녕');

    const frames = await api.streamFrames(ids.generationId);

    expect(frameData(frames[0])).toMatchObject({ context: { truncated: false, excludedCount: 0, firstIncludedMessageId: greetingId } });
  });

  it('GET messages: 완료된 응답의 finishReason과 nextBefore를 돌려준다', async () => {
    const { session } = await newSession();
    const ids = await api.sendOk(session.id, '안녕');
    await settle(chatApp);

    const page = await api.messages(session.id);

    expect(page.nextBefore).toBeNull();
    const assistant = page.items.find((message) => message.id === ids.assistantMessageId);
    expect(assistant).toMatchObject({ status: 'complete', content: '안녕하세요', finishReason: 'stop', errorCode: null, modelProfileId: 'qwen3-8b' });
  });
});

describe('실패: SSE error와 failed 행, 다음 전송 (AC13)', () => {
  it('N개 토큰 뒤 일반 오류: SSE error(internal, 한국어 메시지), 부분 응답이 failed 행으로 저장, user 메시지는 complete', async () => {
    llm.enqueueScript({ tokens: ['부', '분', '응', '답'], failure: { error: new Error(`${SENTINEL}-provider`), afterTokens: 2 } });
    const { session } = await newSession();
    const ids = await api.sendOk(session.id, '안녕');

    const frames = await api.streamFrames(ids.generationId);
    await settle(chatApp);

    expect(frames.map((frame) => frame.event)).toEqual(['meta', 'token', 'token', 'error']);
    expect(frameData(frames[3])).toEqual({ code: 'internal', message: generationErrorMessage('internal', 'qwen3:8b') });
    expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'failed', content: '부분', error_code: 'internal' });
    expect((await messageRow(database.seed, ids.userMessageId)).status).toBe('complete');
    expect(await activeLeaf(database.seed, session.id)).toBe(ids.assistantMessageId);
  });

  it.each([
    ['connection', { kind: 'connection' as const }, 'ollama_unavailable'],
    ['model_not_installed', { kind: 'model_not_installed' as const, model: 'qwen3:8b' }, 'model_not_installed'],
    ['stream_error', { kind: 'stream_error' as const }, 'internal'],
  ])('LlmChatError %s → error_code %s (SSE와 행이 같은 코드)', async (_name, failure, code) => {
    llm.enqueueScript({ tokens: [], failure: { error: new LlmChatError(failure), afterTokens: 0 } });
    const { session } = await newSession();
    const ids = await api.sendOk(session.id, '안녕');

    const frames = await api.streamFrames(ids.generationId);
    await settle(chatApp);

    expect(frameData(frames.at(-1))).toMatchObject({ code });
    expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'failed', error_code: code });
    const page = await api.messages(session.id);
    expect(page.items.find((message) => message.id === ids.assistantMessageId)).toMatchObject({ status: 'failed', errorCode: code });
  });

  it('실패 뒤 다음 전송은 202이고 다음 프롬프트에는 실패한 응답이 없으며 그 턴의 사용자 메시지는 남는다', async () => {
    llm.enqueueScript({ tokens: ['부분응답'], failure: { error: new Error('x'), afterTokens: 1 } });
    const { session } = await newSession();
    const first = await api.sendOk(session.id, '실패하는 질문');
    await api.streamFrames(first.generationId);
    await settle(chatApp);

    const second = await api.send(session.id, '다음 질문');
    await settle(chatApp);

    expect(second.status).toBe(202);
    const prompt = llm.chatCalls[1]?.request.messages.map((message) => message.content) ?? [];
    expect(prompt).not.toContain('부분응답');
    expect(prompt).toContain('실패하는 질문');
    expect(prompt.at(-1)).toBe('다음 질문');
  });
});

describe('연결 종료는 생성을 중단하지 않는다 (AC15)', () => {
  it('첫 토큰을 받은 뒤 클라이언트가 끊어도 LLM 신호는 중단되지 않고 행은 전체 내용으로 complete가 된다', async () => {
    const hold = deferred();
    llm.enqueueScript({ tokens: ['하나', '둘', '셋'], holdAfterTokens: { afterTokens: 1, release: hold.promise } });
    const { session } = await newSession();
    const ids = await api.sendOk(session.id, '안녕');
    const connection = await api.stream(ids.generationId);
    await connection.waitFor((text) => text.includes('event: token'));

    connection.close();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(llm.chatCalls[0]?.signal.aborted).toBe(false);
    hold.resolve();
    await settle(chatApp);

    expect(llm.chatCalls[0]?.signal.aborted).toBe(false);
    expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'complete', content: '하나둘셋' });
  });

  it('구독자가 한 번도 없어도 생성은 끝까지 저장된다', async () => {
    const { session } = await newSession();
    const ids = await api.sendOk(session.id, '안녕');

    await settle(chatApp);

    expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'complete', content: '안녕하세요' });
  });
});

describe('로그에는 숫자·ID·열거값만 (AC17)', () => {
  it('캐릭터/페르소나/사용자/모델 텍스트와 Idempotency-Key 값이 모든 로그(요청 로그 포함)에 없고, 생성마다 "generation finished"가 정확히 한 줄이다', async () => {
    const persona = await api.createPersona(`${SENTINEL}-persona`, `${SENTINEL}-persona-description`);
    const { session } = await newSession(
      {
        description: `${SENTINEL}-description`,
        systemPrompt: `${SENTINEL}-system`,
        greeting: `${SENTINEL}-greeting`,
      },
      { personaId: persona.id },
    );
    llm.enqueueScript({ tokens: [`${SENTINEL}-token`] });
    llm.enqueueScript({ tokens: [`${SENTINEL}-partial`], failure: { error: new Error(`${SENTINEL}-error-body`), afterTokens: 1 } });
    const secretKey = 'example-secret-idempotency-key-9z8y';

    const ok = await api.sendOk(session.id, `${SENTINEL}-user-message`, secretKey);
    await settle(chatApp);
    const failing = await api.sendOk(session.id, `${SENTINEL}-user-message-2`);
    await settle(chatApp);
    await api.send(session.id, '안녕', { key: secretKey });

    const text = logs.text();
    expect(text).not.toContain(SENTINEL);
    expect(text).not.toContain(secretKey);
    const finishedLines = logs.lines.filter((line) => line['msg'] === 'generation finished');
    expect(finishedLines).toHaveLength(2);
    expect(finishedLines.map((line) => line['generationId'])).toEqual([ok.generationId, failing.generationId]);
    expect(finishedLines.map((line) => line['outcome'])).toEqual(['complete', 'internal']);
    // 요청 로그의 Idempotency-Key 헤더는 값이 가려져 있다
    const requestLines = logs.lines.filter((line) => typeof line['req'] === 'object' && line['req'] !== null && 'headers' in line['req']);
    const redacted = requestLines.flatMap((line) => {
      const req = line['req'];
      const headers = typeof req === 'object' && req !== null && 'headers' in req ? req.headers : undefined;
      return typeof headers === 'object' && headers !== null && 'idempotency-key' in headers ? [headers['idempotency-key']] : [];
    });
    expect(redacted.length).toBeGreaterThan(0);
    expect(new Set(redacted)).toEqual(new Set(['[REDACTED]']));
  });
});

describe('접근 제어: 거부된 요청은 DB를 바꾸지 않는다 (AC20)', () => {
  it('교차 출처 403, text/plain 415', async () => {
    const { session } = await newSession();
    const before = { messages: await countRows(database.seed, 'messages'), keys: await countRows(database.seed, 'idempotency_keys') };

    const crossOrigin = await chatApp.app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/messages`,
      headers: { host: chatApp.host, origin: 'http://evil.example', 'content-type': 'application/json', 'idempotency-key': 'example-key-guard-1' },
      payload: JSON.stringify({ content: '안녕' }),
    });
    const plain = await chatApp.app.inject({
      method: 'POST',
      url: `/api/sessions/${session.id}/messages`,
      headers: { host: chatApp.host, origin: chatApp.origin, 'content-type': 'text/plain', 'idempotency-key': 'example-key-guard-2' },
      payload: '{"content":"안녕"}',
    });

    expect(crossOrigin.statusCode).toBe(403);
    expect(plain.statusCode).toBe(415);
    expect({ messages: await countRows(database.seed, 'messages'), keys: await countRows(database.seed, 'idempotency_keys') }).toEqual(before);
    expect(llm.chatCalls).toHaveLength(0);
  });
});

describe('재시작과 남은 streaming 행 (AC16)', () => {
  it('주인 없는 streaming 리프가 있어도 다음 전송은 202이고 옛 행은 failed(interrupted)가 된다 (영구 409 없음)', async () => {
    const { session } = await newSession();
    const greeting = await activeLeaf(database.seed, session.id);
    const stale = await database.seed.pool.query<{ id: string }>(
      "INSERT INTO messages (id, session_id, parent_id, role, status, content, model_profile_id) VALUES (gen_random_uuid(), $1, $2, 'assistant', 'streaming', '', 'qwen3-8b') RETURNING id",
      [session.id, greeting],
    );
    const staleId = stale.rows[0]?.id ?? '';
    await database.seed.pool.query('UPDATE chat_sessions SET active_leaf_id = $2 WHERE id = $1', [session.id, staleId]);

    const reply = await api.send(session.id, '안녕');
    await settle(chatApp);

    expect(reply.status).toBe(202);
    expect(await messageRow(database.seed, staleId)).toMatchObject({ status: 'failed', error_code: 'interrupted' });
    const ids = SendMessageResponseSchema.parse(json(reply));
    expect((await messageRow(database.seed, ids.userMessageId)).parent_id).toBe(staleId);
  });

  it('새 앱을 띄우면(부팅) 남은 모든 streaming 행이 failed(interrupted)가 된다 (내용 유지)', async () => {
    const { session } = await newSession();
    const greeting = await activeLeaf(database.seed, session.id);
    const leftover = await database.seed.pool.query<{ id: string }>(
      "INSERT INTO messages (id, session_id, parent_id, role, status, content, model_profile_id) VALUES (gen_random_uuid(), $1, $2, 'assistant', 'streaming', '부분', 'qwen3-8b') RETURNING id",
      [session.id, greeting],
    );
    const leftoverId = leftover.rows[0]?.id ?? '';
    const bootLogs = capturedLogs();

    const second = await createChatApp({ databaseUrl: database.postgres.url, llm: new FakeLlmProvider(), logger: bootLogs.logger });
    await closeChatApp(second);

    expect(await messageRow(database.seed, leftoverId)).toMatchObject({ status: 'failed', error_code: 'interrupted', content: '부분' });
    expect(bootLogs.lines.find((line) => line['msg'] === 'orphaned generations swept')).toMatchObject({ count: 1 });
  });

  it('생성 중에 앱을 닫으면 3초 안에 끝나고, SSE에는 error(interrupted)가 가며, 행은 부분 내용으로 failed(interrupted)다', async () => {
    const shutdownLogs = capturedLogs();
    const shutdownLlm = new FakeLlmProvider();
    const hold = deferred();
    shutdownLlm.enqueueScript({ tokens: ['부분', '응답'], holdAfterTokens: { afterTokens: 1, release: hold.promise } });
    const second = await createChatApp({ databaseUrl: database.postgres.url, llm: shutdownLlm, listen: true, logger: shutdownLogs.logger });
    const secondApi = new ApiDriver(second);
    const { session } = await newSession();
    const ids = await secondApi.sendOk(session.id, '안녕');
    const connection = await secondApi.stream(ids.generationId);
    await connection.waitFor((text) => text.includes('event: token'));

    const startedAt = performance.now();
    await closeChatApp(second);
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(4000);
    await connection.waitFor(finished);
    const frames = parseSseFrames(connection.text());
    expect(frames.at(-1)?.event).toBe('error');
    expect(frameData(frames.at(-1))).toMatchObject({ code: 'interrupted', message: '서버가 다시 시작되어 응답이 중단되었습니다.' });
    expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'failed', error_code: 'interrupted', content: '부분' });
  });
});

describe('종료 창과 NUL 토큰 (리뷰 1회차)', () => {
  it('종료 창에서 POST는 503 SERVICE_UNAVAILABLE이고 행·멱등 키·러너가 없다. 종료 전에 시작한 생성은 interrupted로 저장된다', async () => {
    const shutdownLlm = new FakeLlmProvider();
    const hold = deferred();
    shutdownLlm.enqueueScript({ tokens: ['부분', '응답'], holdAfterTokens: { afterTokens: 1, release: hold.promise } });
    const second = await createChatApp({ databaseUrl: database.postgres.url, llm: shutdownLlm, listen: true });
    const secondApi = new ApiDriver(second);
    try {
      const { session } = await newSession();
      const started = await secondApi.sendOk(session.id, '안녕');
      const stream = await secondApi.stream(started.generationId);
      await stream.waitFor((text) => text.includes('event: token'));
      const before = { messages: await countRows(database.seed, 'messages'), keys: await countRows(database.seed, 'idempotency_keys') };

      // 종료 창: Nest는 HTTP 서버를 멈추기 전에 beforeApplicationShutdown을 실행하므로 이 사이에도 요청이 들어올 수 있다
      await second.runner.beforeApplicationShutdown();
      const rejected = await secondApi.send(session.id, '종료 중 전송');
      const rejectedStream = await fetch(secondApi.streamUrl(started.generationId));

      expect(rejected.status).toBe(503);
      expect(errorOf(rejected)).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect(rejectedStream.status).toBe(503);
      expect({ messages: await countRows(database.seed, 'messages'), keys: await countRows(database.seed, 'idempotency_keys') }).toEqual(before);
      expect(shutdownLlm.chatCalls).toHaveLength(1);
      expect(second.runner.runningCount).toBe(0);
      expect(await messageRow(database.seed, started.assistantMessageId)).toMatchObject({ status: 'failed', error_code: 'interrupted', content: '부분' });
    } finally {
      hold.resolve();
      await closeChatApp(second);
    }
  });

  it('읽지 않는 SSE 구독자가 연결돼 있어도 app.close()는 제한 시간 안에 끝난다 (스트림이 종료를 막지 않는다)', async () => {
    const closeLlm = new FakeLlmProvider();
    closeLlm.enqueueScript({ tokens: ['부분', '응답'], holdAfterTokens: { afterTokens: 1, release: new Promise<void>(() => undefined) } });
    const second = await createChatApp({ databaseUrl: database.postgres.url, llm: closeLlm, listen: true });
    const secondApi = new ApiDriver(second);
    const { session } = await newSession();
    const started = await secondApi.sendOk(session.id, '안녕');
    // 응답을 읽지 않는 클라이언트: 요청만 보내고 소켓을 pause한다
    const socket = connect(second.port, '127.0.0.1');
    await new Promise<void>((resolve) => {
      socket.once('connect', resolve);
    });
    socket.write(`GET /api/generations/${started.generationId}/stream HTTP/1.1\r\nHost: ${second.host}\r\nConnection: keep-alive\r\n\r\n`);
    socket.pause();
    await vi.waitFor(() => {
      expect(second.streams.openCount).toBe(1);
    });

    const startedAt = performance.now();
    await closeChatApp(second);
    const elapsedMs = performance.now() - startedAt;
    socket.destroy();

    expect(elapsedMs).toBeLessThan(5000);
    expect(await messageRow(database.seed, started.assistantMessageId)).toMatchObject({ status: 'failed', error_code: 'interrupted', content: '부분' });
  });

  it('토큰에 NUL이 섞여도 500이 아니다: 스트림 텍스트와 저장 내용이 같고(NUL 제거) 행은 complete다', async () => {
    llm.enqueueScript({ tokens: ['안\u0000녕', '\u0000', '하세요\u0000'] });
    const { session } = await newSession();
    const ids = await api.sendOk(session.id, '안녕');

    const frames = await api.streamFrames(ids.generationId);
    await settle(chatApp);

    const streamed = frames.filter((frame) => frame.event === 'token').map((frame) => GenerationTokenEventSchema.parse(frameData(frame)).text).join('');
    expect(streamed).toBe('안녕하세요');
    expect(frames.at(-1)?.event).toBe('done');
    expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'complete', content: streamed, error_code: null });
  });

  it('부분 응답 저장이 실패해도(주입) 빈 내용으로 재시도해 행이 streaming으로 남지 않는다', async () => {
    llm.enqueueScript({ tokens: ['부분'], failure: { error: new Error('x'), afterTokens: 1 } });
    const { session } = await newSession();
    let failedOnce = false;
    // 부분 응답이 들어 있는 첫 failed UPDATE만 실패시킨다 (풀 직접 쿼리라 transaction 훅이 아니라 pool.query를 바꾼다)
    const pool = appPool(chatApp);
    const originalQuery: unknown = Reflect.get(pool, 'query');
    if (typeof originalQuery !== 'function') {
      throw new TypeError('pool.query is not a function');
    }
    Reflect.set(pool, 'query', (...args: unknown[]): unknown => {
      const first = args[0];
      const text = typeof first === 'string' ? first : typeof first === 'object' && first !== null && 'text' in first && typeof first.text === 'string' ? first.text : '';
      const params = typeof first === 'object' && first !== null && 'values' in first && Array.isArray(first.values) ? first.values : Array.isArray(args[1]) ? args[1] : [];
      if (!failedOnce && /update "messages"/i.test(text) && params.includes('부분') && params.includes('internal')) {
        failedOnce = true;
        return Promise.reject(new Error('injected failure'));
      }
      const result: unknown = Reflect.apply(originalQuery, pool, args);
      return result;
    });
    try {
      const ids = await api.sendOk(session.id, '안녕');
      const frames = await api.streamFrames(ids.generationId);
      await settle(chatApp);

      expect(failedOnce).toBe(true);
      expect(frames.at(-1)?.event).toBe('error');
      expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'failed', content: '', error_code: 'internal' });
    } finally {
      Reflect.deleteProperty(pool, 'query');
    }
  });
});

describe('제한 시간 (AC13)', () => {
  it('첫 토큰이 START 제한 시간 안에 오지 않으면 timeout으로 실패한다 (GENERATION_START_TIMEOUT_MS=1000)', async () => {
    const timeoutLlm = new FakeLlmProvider({ defaultScript: { tokens: ['never'], gate: new Promise<void>(() => undefined) } });
    const second = await createChatApp({ databaseUrl: database.postgres.url, llm: timeoutLlm, listen: true, env: { GENERATION_START_TIMEOUT_MS: '1000' } });
    try {
      const secondApi = new ApiDriver(second);
      const { session } = await newSession();
      const ids = await secondApi.sendOk(session.id, '안녕');

      const frames = await secondApi.streamFrames(ids.generationId);
      await settle(second);

      expect(frameData(frames.at(-1))).toMatchObject({ code: 'timeout', message: '응답 시간이 초과되었습니다.' });
      expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'failed', content: '', error_code: 'timeout' });
      expect(timeoutLlm.chatCalls[0]?.signal.aborted).toBe(true);
    } finally {
      await closeChatApp(second);
    }
  });

  it('토큰 사이가 IDLE 제한 시간을 넘으면 부분 응답과 함께 timeout으로 실패한다 (GENERATION_IDLE_TIMEOUT_MS=1000)', async () => {
    const timeoutLlm = new FakeLlmProvider({ defaultScript: { tokens: ['앞', '뒤'], holdAfterTokens: { afterTokens: 1, release: new Promise<void>(() => undefined) } } });
    const second = await createChatApp({ databaseUrl: database.postgres.url, llm: timeoutLlm, listen: true, env: { GENERATION_IDLE_TIMEOUT_MS: '1000' } });
    try {
      const secondApi = new ApiDriver(second);
      const { session } = await newSession();
      const ids = await secondApi.sendOk(session.id, '안녕');

      const frames = await secondApi.streamFrames(ids.generationId);
      await settle(second);

      expect(frames.map((frame) => frame.event)).toEqual(['meta', 'token', 'error']);
      expect(frameData(frames.at(-1))).toMatchObject({ code: 'timeout' });
      expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'failed', content: '앞', error_code: 'timeout' });
    } finally {
      await closeChatApp(second);
    }
  });
});

describe('404: 모르는 생성', () => {
  it('없는 generationId는 404 GENERATION_NOT_FOUND JSON이다', async () => {
    const response = await fetch(api.streamUrl(randomUUID()));

    expect(response.status).toBe(404);
    expect(errorOf({ status: response.status, body: await response.text() })).toEqual({ code: 'GENERATION_NOT_FOUND', message: 'Generation not found' });
  });
});
