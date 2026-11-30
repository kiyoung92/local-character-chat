import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OllamaStub } from '@lcc/testing';
import type { OllamaStubChatOptions, OllamaStubMode } from '@lcc/testing';
import { GenerationTokenEventSchema, generationErrorMessage } from '@lcc/shared';

import { ApiDriver, countRows, messageRow, resetChatData, settle, startChatDatabase } from '../chat-int-support.js';
import type { ChatDatabase } from '../chat-int-support.js';
import { closeChatApp, createChatApp, frameData, freePort } from '../chat-support.js';
import type { ChatApp, ParsedSseFrame } from '../chat-support.js';
import { newSession } from './chat-stub-helpers.js';

// 실제 Ollama 어댑터(OllamaHttpClient + OllamaLlmProvider)로 /api/chat NDJSON 스텁에 연결하는 종단 간 (AC9, AC12, AC13, AC15, AC20, S6/S7):
// 정상 스트림, 연결 거부, 모델 없음(404), 스트림 중 오류, 잘못된 줄, done 없음, 첫 토큰/유휴 제한 시간

let database: ChatDatabase;
const stubs: OllamaStub[] = [];
const apps: ChatApp[] = [];

beforeAll(async () => {
  database = await startChatDatabase();
});

afterAll(async () => {
  await database.stop();
});

beforeEach(async () => {
  await resetChatData(database.seed);
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((chatApp) => closeChatApp(chatApp)));
  await Promise.all(stubs.splice(0).map((stub) => stub.close()));
});

async function boot(mode: OllamaStubMode, chat: OllamaStubChatOptions = {}, env: Record<string, string> = {}): Promise<{ readonly chatApp: ChatApp; readonly api: ApiDriver; readonly stub: OllamaStub }> {
  const stub = await OllamaStub.start({ mode, chat });
  stubs.push(stub);
  const chatApp = await createChatApp({ databaseUrl: database.postgres.url, listen: true, env: { OLLAMA_BASE_URL: stub.url, ...env } });
  apps.push(chatApp);
  return { chatApp, api: new ApiDriver(chatApp), stub };
}

async function runOnce(api: ApiDriver, chatApp: ChatApp, content = '안녕'): Promise<{ readonly sessionId: string; readonly assistantId: string; readonly userId: string; readonly frames: ParsedSseFrame[] }> {
  const { session } = await newSession(api);
  const ids = await api.sendOk(session.id, content);
  const frames = await api.streamFrames(ids.generationId);
  await settle(chatApp);
  return { sessionId: session.id, assistantId: ids.assistantMessageId, userId: ids.userMessageId, frames };
}

describe('정상 스트림', () => {
  it('NDJSON 토큰을 SSE token으로, 사용량을 done과 DB 행으로 옮긴다 (prompt_eval_count, eval_count, done_reason)', async () => {
    const { chatApp, api } = await boot('chat-ok', { tokens: ['안', '녕', '하세요'], promptEvalCount: 77, promptEvalCachedCount: 5, evalCount: 3, doneReason: 'length' });

    const { assistantId, frames } = await runOnce(api, chatApp);

    expect(frames.map((frame) => frame.event)).toEqual(['meta', 'token', 'token', 'token', 'done']);
    expect(frameData(frames.at(-1))).toEqual({ finishReason: 'length', promptTokens: 77, completionTokens: 3 });
    expect(await messageRow(database.seed, assistantId)).toMatchObject({ status: 'complete', content: '안녕하세요', prompt_tokens: 77, completion_tokens: 3, finish_reason: 'length' });
  });

  it('Ollama로 보낸 요청: POST /api/chat, 구조화된 messages, stream/think/옵션이 프로필대로이고 prompt 계열 필드가 없다 (AC9, AC20)', async () => {
    const { chatApp, api, stub } = await boot('chat-ok');
    const content = '  앞뒤 공백을 유지하는 메시지  ';

    await runOnce(api, chatApp, content);

    const sent = stub.chatBodies[0];
    expect(stub.requests.filter((request) => request.path === '/api/chat')).toEqual([{ method: 'POST', path: '/api/chat' }]);
    expect(sent).toMatchObject({
      model: 'qwen3:8b',
      stream: true,
      think: false,
      options: { num_ctx: 16_384, num_predict: 1000, temperature: 0.8, top_p: 0.9, top_k: 20, repeat_penalty: 1.05 },
    });
    const body = typeof sent === 'object' && sent !== null ? sent : {};
    for (const forbidden of ['prompt', 'raw', 'template', 'system', 'keep_alive']) {
      expect(Object.keys(body), forbidden).not.toContain(forbidden);
    }
    const rawMessages: unknown = 'messages' in body ? body.messages : [];
    const messages: unknown[] = Array.isArray(rawMessages) ? rawMessages : [];
    expect(messages.length).toBeGreaterThanOrEqual(3);
    expect(messages.at(-1)).toEqual({ role: 'user', content });
    expect(messages[0]).toMatchObject({ role: 'system' });
    for (const message of messages) {
      expect(typeof message === 'object' && message !== null ? Object.keys(message).sort() : []).toEqual(['content', 'role']);
    }
  });

  it('NUL이 들어간 토큰(실제 어댑터 경로)도 500 없이 처리한다: 스트림 텍스트 == DB 내용(NUL 제거), 행은 complete', async () => {
    const { chatApp, api } = await boot('chat-ok', { tokens: ['안\u0000녕', '\u0000', '하세요'] });

    const { assistantId, frames } = await runOnce(api, chatApp);

    const streamed = frames.filter((frame) => frame.event === 'token').map((frame) => GenerationTokenEventSchema.parse(frameData(frame)).text).join('');
    expect(streamed).toBe('안녕하세요');
    expect(frames.at(-1)?.event).toBe('done');
    expect(await messageRow(database.seed, assistantId)).toMatchObject({ status: 'complete', content: '안녕하세요' });
  });

  it('연결을 끊어도 생성은 계속된다: 클라이언트가 첫 토큰 뒤에 끊어도 행이 전체 내용으로 완료된다 (실제 어댑터)', async () => {
    const { chatApp, api, stub } = await boot('chat-ok', { tokens: ['하나', '둘', '셋', '넷'], lineDelayMs: 60 });
    const { session } = await newSession(api);
    const ids = await api.sendOk(session.id, '안녕');
    const connection = await api.stream(ids.generationId);
    await connection.waitFor((text) => text.includes('event: token'));

    connection.close();
    await settle(chatApp);

    expect(await messageRow(database.seed, ids.assistantMessageId)).toMatchObject({ status: 'complete', content: '하나둘셋넷' });
    expect(stub.chatBodies).toHaveLength(1);
  });
});

describe('실패 모드 (AC13)', () => {
  it('연결 거부: error ollama_unavailable, 행 failed(내용 없음)', async () => {
    const closed = await freePort();
    const chatApp = await createChatApp({ databaseUrl: database.postgres.url, listen: true, env: { OLLAMA_BASE_URL: `http://127.0.0.1:${String(closed)}` } });
    apps.push(chatApp);
    const api = new ApiDriver(chatApp);

    const { assistantId, frames } = await runOnce(api, chatApp);

    expect(frameData(frames.at(-1))).toEqual({ code: 'ollama_unavailable', message: generationErrorMessage('ollama_unavailable', 'qwen3:8b') });
    expect(await messageRow(database.seed, assistantId)).toMatchObject({ status: 'failed', content: '', error_code: 'ollama_unavailable' });
  });

  it('모델이 설치되지 않음(404): error model_not_installed, 메시지에 모델 태그와 ollama pull 안내가 있고 Ollama의 오류 본문은 없다', async () => {
    const { chatApp, api } = await boot('chat-missing-model');

    const { assistantId, frames } = await runOnce(api, chatApp);

    const error = frameData(frames.at(-1));
    expect(error).toMatchObject({ code: 'model_not_installed' });
    const message = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : '';
    expect(message).toContain('qwen3:8b');
    expect(message).toContain('ollama pull qwen3:8b');
    expect(message).not.toContain('try pulling it first');
    expect(await messageRow(database.seed, assistantId)).toMatchObject({ status: 'failed', error_code: 'model_not_installed' });
  });

  it('스트림 중간 {"error"} 줄: 받은 토큰은 부분 응답으로 저장되고 error internal이다 (Ollama 오류 문구는 노출하지 않는다)', async () => {
    const { chatApp, api } = await boot('chat-error-midstream', { tokens: ['부분', '무시'] });

    const { assistantId, frames } = await runOnce(api, chatApp);

    expect(frames.map((frame) => frame.event)).toEqual(['meta', 'token', 'error']);
    expect(frameData(frames.at(-1))).toEqual({ code: 'internal', message: generationErrorMessage('internal', 'qwen3:8b') });
    expect(frames.at(-1)?.data).not.toContain('stub stream failure');
    expect(await messageRow(database.seed, assistantId)).toMatchObject({ status: 'failed', content: '부분', error_code: 'internal' });
  });

  it('JSON이 아닌 줄(chat-invalid-line)은 internal이다', async () => {
    const { chatApp, api } = await boot('chat-invalid-line');

    const { assistantId, frames } = await runOnce(api, chatApp);

    expect(frameData(frames.at(-1))).toMatchObject({ code: 'internal' });
    expect(await messageRow(database.seed, assistantId)).toMatchObject({ status: 'failed', error_code: 'internal' });
  });

  it('done 없이 끝나는 스트림(chat-no-done)은 받은 토큰을 저장하고 internal이다', async () => {
    const { chatApp, api } = await boot('chat-no-done', { tokens: ['가', '나'] });

    const { assistantId, frames } = await runOnce(api, chatApp);

    expect(frameData(frames.at(-1))).toMatchObject({ code: 'internal' });
    expect(await messageRow(database.seed, assistantId)).toMatchObject({ status: 'failed', content: '가나', error_code: 'internal' });
  });

  it('첫 토큰 제한 시간: 응답이 없으면(chat-hang) GENERATION_START_TIMEOUT_MS 뒤 timeout이다', async () => {
    const { chatApp, api, stub } = await boot('chat-hang', {}, { GENERATION_START_TIMEOUT_MS: '1000' });
    const startedAt = performance.now();

    const { assistantId, frames } = await runOnce(api, chatApp);
    const elapsedMs = performance.now() - startedAt;

    expect(frameData(frames.at(-1))).toMatchObject({ code: 'timeout' });
    expect(await messageRow(database.seed, assistantId)).toMatchObject({ status: 'failed', content: '', error_code: 'timeout' });
    expect(stub.chatBodies).toHaveLength(1);
    expect(elapsedMs).toBeGreaterThanOrEqual(900);
    expect(elapsedMs).toBeLessThan(8000);
  });

  it('유휴 제한 시간: 토큰 뒤 응답이 멈추면(chat-stall) GENERATION_IDLE_TIMEOUT_MS 뒤 부분 응답과 함께 timeout이다', async () => {
    const { chatApp, api } = await boot('chat-stall', { tokens: ['앞부분'] }, { GENERATION_IDLE_TIMEOUT_MS: '1000' });

    const { assistantId, frames } = await runOnce(api, chatApp);

    expect(frames.map((frame) => frame.event)).toEqual(['meta', 'token', 'error']);
    expect(await messageRow(database.seed, assistantId)).toMatchObject({ status: 'failed', content: '앞부분', error_code: 'timeout' });
  });

  it('실패 뒤 같은 대화에서 다음 전송이 정상 처리된다 (스텁을 정상으로 되돌림)', async () => {
    const { chatApp, api, stub } = await boot('chat-error-midstream', { tokens: ['부분'] });
    const { session } = await newSession(api);
    const first = await api.sendOk(session.id, '첫 질문');
    await api.streamFrames(first.generationId);
    await settle(chatApp);
    stub.setMode('chat-ok');
    stub.setChatOptions({ tokens: ['정상', '응답'] });

    const second = await api.sendOk(session.id, '다음 질문');
    await api.streamFrames(second.generationId);
    await settle(chatApp);

    expect(await messageRow(database.seed, second.assistantMessageId)).toMatchObject({ status: 'complete', content: '정상응답' });
    expect(await countRows(database.seed, 'messages', `session_id = '${session.id}' AND status = 'failed'`)).toBe(1);
    const secondBody = stub.chatBodies[1];
    expect(JSON.stringify(secondBody)).not.toContain('부분');
  });
});
