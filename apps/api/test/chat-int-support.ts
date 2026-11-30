import { createDbClient, runMigrations, seedLocalUser } from '@lcc/db';
import type { DbClient } from '@lcc/db';
import {
  ApiErrorSchema,
  CharacterSchema,
  GenerationStreamEventSchema,
  PersonaSchema,
  SendMessageResponseSchema,
  SessionMessageListResponseSchema,
  SessionSchema,
} from '@lcc/shared';
import type { Character, Persona, SendMessageResponse, Session } from '@lcc/shared';
import { startPostgres } from '@lcc/testing';
import type { PostgresTestContainer } from '@lcc/testing';

import { frameData, openSse, parseSseFrames } from './chat-support.js';
import type { ChatApp, ParsedSseFrame, SseConnection } from './chat-support.js';

// 채팅 통합 테스트 공통: 실제 Postgres, API 호출 드라이버(캐릭터/대화 만들기, 전송, 조회, 스트림)

export interface ChatDatabase {
  readonly postgres: PostgresTestContainer;
  readonly seed: DbClient;
  readonly stop: () => Promise<void>;
}

export async function startChatDatabase(): Promise<ChatDatabase> {
  const postgres = await startPostgres();
  const seed = createDbClient(postgres.url, { max: 4, applicationName: 'lcc-api-chat-test-seed' });
  await runMigrations(seed.db);
  await seedLocalUser(seed.db);
  return {
    postgres,
    seed,
    stop: async () => {
      await seed.close();
      await postgres.container.stop();
    },
  };
}

// 세션/메시지/멱등 키를 모두 비운다 (users의 local 시드는 유지)
export async function resetChatData(seed: DbClient): Promise<void> {
  await seed.pool.query('TRUNCATE personas, characters CASCADE');
  await seed.pool.query('TRUNCATE idempotency_keys');
}

export interface Reply {
  readonly status: number;
  readonly body: string;
}

export function json(reply: Reply): unknown {
  return JSON.parse(reply.body);
}

export function errorOf(reply: Reply) {
  return ApiErrorSchema.parse(json(reply)).error;
}

export function characterContent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    description: '예시 설명',
    personality: '예시 성격',
    scenario: '예시 시나리오',
    greeting: '{{char}}: 안녕하세요, {{user}}!',
    alternateGreetings: [],
    exampleDialogs: [],
    systemPrompt: '예시 시스템 프롬프트',
    postHistoryInstructions: '예시 지시',
    lang: 'ko',
    ...overrides,
  };
}

export class ApiDriver {
  constructor(readonly chatApp: ChatApp) {}

  private async call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const base: Record<string, string> = { host: this.chatApp.host };
    if (method !== 'GET') {
      base['origin'] = this.chatApp.origin;
    }
    if (payload !== undefined) {
      base['content-type'] = 'application/json';
    }
    const response = await this.chatApp.app.inject({
      method,
      url,
      headers: { ...base, ...headers },
      ...(payload === undefined ? {} : { payload: typeof payload === 'string' ? payload : JSON.stringify(payload) }),
    });
    return { status: response.statusCode, body: response.body };
  }

  async createCharacter(name = '예시 캐릭터', overrides: Record<string, unknown> = {}): Promise<Character> {
    const reply = await this.call('POST', '/api/characters', { name, ...characterContent(overrides) });
    if (reply.status !== 201) {
      throw new Error(`createCharacter failed: ${String(reply.status)} ${reply.body.slice(0, 200)}`);
    }
    return CharacterSchema.parse(json(reply));
  }

  async createPersona(name = '예시 페르소나', description = ''): Promise<Persona> {
    const reply = await this.call('POST', '/api/personas', { name, description });
    if (reply.status !== 201) {
      throw new Error(`createPersona failed: ${String(reply.status)}`);
    }
    return PersonaSchema.parse(json(reply));
  }

  async createSession(character: Character, overrides: Record<string, unknown> = {}): Promise<Session> {
    const reply = await this.call('POST', '/api/sessions', {
      characterId: character.id,
      characterVersionNo: character.currentVersion.versionNo,
      ...overrides,
    });
    if (reply.status !== 201) {
      throw new Error(`createSession failed: ${String(reply.status)} ${reply.body.slice(0, 200)}`);
    }
    return SessionSchema.parse(json(reply));
  }

  send(sessionId: string, content: unknown, options: { readonly key?: string | null; readonly headers?: Record<string, string> } = {}): Promise<Reply> {
    const key = options.key === undefined ? `example-key-${crypto.randomUUID()}` : options.key;
    return this.call('POST', `/api/sessions/${sessionId}/messages`, { content }, { ...(key === null ? {} : { 'idempotency-key': key }), ...options.headers });
  }

  async sendOk(sessionId: string, content: string, key?: string): Promise<SendMessageResponse> {
    const reply = await this.send(sessionId, content, key === undefined ? {} : { key });
    if (reply.status !== 202 && reply.status !== 200) {
      throw new Error(`send failed: ${String(reply.status)} ${reply.body.slice(0, 300)}`);
    }
    return SendMessageResponseSchema.parse(json(reply));
  }

  async messages(sessionId: string, query = ''): Promise<ReturnType<typeof SessionMessageListResponseSchema.parse>> {
    const reply = await this.call('GET', `/api/sessions/${sessionId}/messages${query}`);
    if (reply.status !== 200) {
      throw new Error(`messages failed: ${String(reply.status)} ${reply.body.slice(0, 200)}`);
    }
    return SessionMessageListResponseSchema.parse(json(reply));
  }

  streamUrl(generationId: string): string {
    return `${this.chatApp.baseUrl}/api/generations/${generationId}/stream`;
  }

  stream(generationId: string, headers: Record<string, string> = {}): Promise<SseConnection> {
    return openSse(this.streamUrl(generationId), { headers });
  }

  // 스트림을 끝까지 읽어 프레임 목록으로 돌려준다 (종료 이벤트 또는 서버 종료까지)
  async streamFrames(generationId: string): Promise<ParsedSseFrame[]> {
    const connection = await this.stream(generationId);
    await connection.waitFor((text) => text.includes('event: done') || text.includes('event: error'));
    return parseSseFrames(connection.text());
  }
}

// 스트림 프레임을 공유 스키마로 검증해 { event, id, data } 형태로 돌려준다 (계약 일치 확인)
export function validatedFrames(frames: readonly ParsedSseFrame[]): ReturnType<typeof GenerationStreamEventSchema.parse>[] {
  return frames.map((frame) =>
    GenerationStreamEventSchema.parse({
      event: frame.event,
      ...(frame.id === undefined ? {} : { id: Number(frame.id) }),
      data: frameData(frame),
    }),
  );
}

// 에러/완료까지 걸린 뒤에도 러너가 DB 저장을 끝내도록 기다린다
export async function settle(chatApp: ChatApp): Promise<void> {
  await chatApp.runner.whenIdle();
}

export async function messageRow(
  seed: DbClient,
  id: string,
): Promise<{ readonly status: string; readonly content: string; readonly error_code: string | null; readonly finish_reason: string | null; readonly prompt_tokens: number | null; readonly completion_tokens: number | null; readonly parent_id: string | null; readonly role: string; readonly model_profile_id: string | null }> {
  const result = await seed.pool.query<{
    status: string;
    content: string;
    error_code: string | null;
    finish_reason: string | null;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    parent_id: string | null;
    role: string;
    model_profile_id: string | null;
  }>('SELECT status, content, error_code, finish_reason, prompt_tokens, completion_tokens, parent_id, role, model_profile_id FROM messages WHERE id = $1', [id]);
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error(`message ${id} not found`);
  }
  return row;
}

export async function countRows(seed: DbClient, table: string, where = 'TRUE'): Promise<number> {
  const result = await seed.pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table} WHERE ${where}`);
  return Number(result.rows[0]?.count ?? '0');
}

export async function activeLeaf(seed: DbClient, sessionId: string): Promise<string | null> {
  const result = await seed.pool.query<{ active_leaf_id: string | null }>('SELECT active_leaf_id FROM chat_sessions WHERE id = $1', [sessionId]);
  return result.rows[0]?.active_leaf_id ?? null;
}
