import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { createServer } from 'node:net';

import type { RawEnv, TokenEstimator } from '@lcc/adapters';
import type { LlmProvider } from '@lcc/core';
import type { ChatContextSourceRecord, ChatRepository, DbClient, SessionMessageRecord, SessionRepository } from '@lcc/db';
import { CharacterIdSchema, CharacterVersionIdSchema, ModelProfileIdSchema, SessionIdSchema, err, ok, newMessageId } from '@lcc/shared';
import type { MessageId, SessionId } from '@lcc/shared';
import type { NestApplicationOptions } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { pino } from 'pino';
import type { Logger } from 'pino';
import { Writable } from 'node:stream';
import { vi } from 'vitest';

import { API_GLOBAL_PREFIX, createApiFastifyAdapter } from '../src/app.factory.js';
import { AppModule } from '../src/app.module.js';
import { CHAT_REPOSITORY } from '../src/chat/chat.tokens.js';
import { GenerationRegistry } from '../src/chat/generation-registry.js';
import { GenerationRunner } from '../src/chat/generation-runner.js';
import { GenerationStreams } from '../src/chat/generation-streams.js';
import { InMemoryGenerationBuffer } from '../src/chat/in-memory-generation-buffer.js';
import { registerHostAllowlist } from '../src/common/host-allowlist.js';
import { registerMutationGuard } from '../src/common/mutation-guard.js';
import type { ApiRuntimeConfig } from '../src/config/env.module.js';
import { DB_CLIENT } from '../src/infra/database.module.js';
import { LLM_PROVIDER } from '../src/infra/llm.module.js';
import { SESSION_REPOSITORY } from '../src/sessions/sessions.service.js';
import { TOKEN_ESTIMATOR } from '../src/tokenizer/token-estimator.module.js';
import { buildEnv, loadRealModels, silentLogger } from './support.js';

// 채팅 API 테스트 공통 헬퍼 (가짜 저장소, 실제 listen 앱, SSE 파서)

const APP_OPTIONS: Readonly<Pick<NestApplicationOptions, 'logger'>> = { logger: false };

// 아무도 쓰지 않는 로컬 포트 (listen 직전까지 예약하지는 못하므로 즉시 쓴다)
export async function freePort(): Promise<number> {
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

export const QWEN = ModelProfileIdSchema.parse('qwen3-8b');

export type ChatMock = {
  [Key in keyof ChatRepository]: ReturnType<typeof vi.fn<ChatRepository[Key]>>;
};

// 모든 메서드가 vi.fn인 가짜 ChatRepository. 기본 sendMessage는 새 ID를 그대로 "created"로 돌려준다
export function fakeChatRepository(overrides: Partial<ChatRepository> = {}): ChatMock {
  return {
    findIdempotency: vi.fn<ChatRepository['findIdempotency']>(overrides.findIdempotency ?? (() => Promise.resolve(undefined))),
    sendMessage: vi.fn<ChatRepository['sendMessage']>(
      overrides.sendMessage ??
        ((_owner, data) =>
          Promise.resolve({ kind: 'created', ids: { userMessageId: data.userMessageId, assistantMessageId: data.assistantMessageId } })),
    ),
    completeGeneration: vi.fn<ChatRepository['completeGeneration']>(overrides.completeGeneration ?? (() => Promise.resolve(true))),
    failGeneration: vi.fn<ChatRepository['failGeneration']>(overrides.failGeneration ?? (() => Promise.resolve(true))),
    failOrphanedGenerations: vi.fn<ChatRepository['failOrphanedGenerations']>(overrides.failOrphanedGenerations ?? (() => Promise.resolve(0))),
  };
}

export type SessionsMock = {
  [Key in keyof SessionRepository]: ReturnType<typeof vi.fn<SessionRepository[Key]>>;
};

export function messageRecord(overrides: Partial<SessionMessageRecord> = {}): SessionMessageRecord {
  return {
    id: newMessageId(),
    parentId: null,
    role: 'assistant',
    content: '예시 인사',
    status: 'complete',
    modelProfileId: null,
    finishReason: null,
    errorCode: null,
    createdAt: new Date('2026-01-02T03:04:05.678Z'),
    editedAt: null,
    ...overrides,
  };
}

export function contextSource(overrides: Partial<ChatContextSourceRecord> = {}): ChatContextSourceRecord {
  const greeting = messageRecord();
  return {
    sessionId: SessionIdSchema.parse(randomUUID()),
    modelProfileId: QWEN,
    activeLeafId: greeting.id,
    character: { id: CharacterIdSchema.parse(randomUUID()), name: '예시 캐릭터' },
    characterVersion: {
      id: CharacterVersionIdSchema.parse(randomUUID()),
      versionNo: 1,
      lang: 'ko',
      systemPrompt: '예시 시스템 프롬프트',
      description: '예시 설명',
      personality: '',
      scenario: '',
      exampleDialogs: [],
      postHistoryInstructions: '',
    },
    persona: null,
    activePath: [greeting],
    ...overrides,
  };
}

export function fakeSessionRepository(source: () => ChatContextSourceRecord | undefined = () => contextSource()): SessionsMock {
  return {
    create: vi.fn<SessionRepository['create']>(() => Promise.resolve(err({ kind: 'character_not_found' }))),
    list: vi.fn<SessionRepository['list']>(() => Promise.resolve([])),
    get: vi.fn<SessionRepository['get']>(() => Promise.resolve(err({ kind: 'not_found' }))),
    update: vi.fn<SessionRepository['update']>(() => Promise.resolve(err({ kind: 'not_found' }))),
    remove: vi.fn<SessionRepository['remove']>(() => Promise.resolve(err({ kind: 'not_found' }))),
    listActivePath: vi.fn<SessionRepository['listActivePath']>(() => Promise.resolve(ok({ items: [], nextBefore: null }))),
    getChatContextSource: vi.fn<SessionRepository['getChatContextSource']>(() => {
      const value = source();
      return Promise.resolve(value === undefined ? err({ kind: 'not_found' }) : ok(value));
    }),
  };
}

export interface ChatAppOptions {
  // 지정하면 SESSION_REPOSITORY/CHAT_REPOSITORY를 가짜로 바꾼다 (DB 없음). 없으면 databaseUrl의 실제 저장소를 쓴다
  readonly sessions?: SessionRepository;
  readonly chat?: ChatRepository;
  // 지정하면 LLM_PROVIDER를 바꾼다. 없으면 실제 어댑터(OLLAMA_BASE_URL)를 쓴다
  readonly llm?: LlmProvider;
  readonly databaseUrl?: string;
  readonly env?: RawEnv;
  // 실제 포트에서 listen한다 (SSE 테스트). 기본은 inject 전용
  readonly listen?: boolean;
  readonly logger?: Logger;
}

export interface ChatApp {
  readonly app: NestFastifyApplication;
  readonly port: number;
  // 허용 목록에 있는 Host 헤더 값
  readonly host: string;
  readonly origin: string;
  readonly baseUrl: string;
  readonly llm: LlmProvider | undefined;
  readonly registry: GenerationRegistry;
  readonly runner: GenerationRunner;
  readonly buffer: InMemoryGenerationBuffer;
  readonly streams: GenerationStreams;
}

// createApp과 같은 순서(Host 허용 목록 → mutation guard → 전역 접두사)로 만든 테스트 앱.
// 호출자가 close()를 책임진다 (closeChatApp)
export async function createChatApp(options: ChatAppOptions): Promise<ChatApp> {
  const port = await freePort();
  const logger = options.logger ?? silentLogger();
  const config: ApiRuntimeConfig = {
    env: buildEnv({ API_PORT: String(port), ...(options.databaseUrl === undefined ? {} : { DATABASE_URL: options.databaseUrl }), ...options.env }),
    models: await loadRealModels(),
    logger,
  };
  let builder = Test.createTestingModule({ imports: [AppModule.forRoot(config)] });
  if (options.sessions !== undefined) {
    builder = builder.overrideProvider(SESSION_REPOSITORY).useValue(options.sessions);
  }
  if (options.chat !== undefined) {
    builder = builder.overrideProvider(CHAT_REPOSITORY).useValue(options.chat);
  }
  if (options.llm !== undefined) {
    builder = builder.overrideProvider(LLM_PROVIDER).useValue(options.llm);
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(createApiFastifyAdapter(), APP_OPTIONS);
  const fastify = app.getHttpAdapter().getInstance();
  registerHostAllowlist(fastify, config.env.allowedHosts, logger);
  registerMutationGuard(fastify, config.env.allowedHosts, logger);
  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  await app.init();
  await fastify.ready();
  if (options.listen === true) {
    await app.listen(port, '127.0.0.1');
  }
  const host = `127.0.0.1:${String(port)}`;
  return {
    app,
    port,
    host,
    origin: `http://${host}`,
    baseUrl: `http://${host}`,
    llm: options.llm,
    registry: app.get(GenerationRegistry),
    runner: app.get(GenerationRunner),
    buffer: app.get(InMemoryGenerationBuffer),
    streams: app.get(GenerationStreams),
  };
}

export async function closeChatApp(chatApp: ChatApp): Promise<void> {
  await chatApp.app.close();
}

// key를 null로 주면 Idempotency-Key 헤더를 보내지 않는다
export function sendHeaders(chatApp: ChatApp, key: string | null = 'example-key-0001'): Record<string, string> {
  return {
    host: chatApp.host,
    origin: chatApp.origin,
    'content-type': 'application/json',
    ...(key === null ? {} : { 'idempotency-key': key }),
  };
}

export interface ParsedSseFrame {
  readonly id: string | undefined;
  readonly event: string | undefined;
  readonly data: string | undefined;
  // 주석 프레임(': ping')의 내용
  readonly comment: string | undefined;
}

// SSE 텍스트를 프레임(빈 줄로 구분)으로 나눠 필드를 읽는다
export function parseSseFrames(text: string): ParsedSseFrame[] {
  const frames: ParsedSseFrame[] = [];
  for (const block of text.split('\n\n')) {
    if (block === '') {
      continue;
    }
    const fields = new Map<string, string>();
    let comment: string | undefined;
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) {
        comment = line.slice(1).trim();
        continue;
      }
      const separator = line.indexOf(': ');
      if (separator !== -1) {
        fields.set(line.slice(0, separator), line.slice(separator + 2));
      }
    }
    frames.push({ id: fields.get('id'), event: fields.get('event'), data: fields.get('data'), comment });
  }
  return frames;
}

// 이벤트 프레임의 data를 JSON으로 읽는다
export function frameData(frame: ParsedSseFrame | undefined): unknown {
  return frame?.data === undefined ? undefined : JSON.parse(frame.data);
}

// node:http로 연 SSE 요청. fetch와 달리 Host 헤더를 마음대로 줄 수 있고 읽은 바이트가 Buffer로 타입이 정해진다
export interface SseConnection {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  // 지금까지 받은 본문 전체
  readonly text: () => string;
  // 조건이 맞거나 응답이 끝날 때까지 기다린다 (최대 timeoutMs)
  readonly waitFor: (predicate: (text: string) => boolean, timeoutMs?: number) => Promise<string>;
  // 응답이 끝났는지(서버가 닫았는지)
  readonly ended: () => boolean;
  // 클라이언트 쪽에서 연결을 끊는다
  readonly close: () => void;
}

export async function openSse(
  url: string,
  options: { readonly headers?: Record<string, string>; readonly method?: 'GET' | 'HEAD' } = {},
): Promise<SseConnection> {
  return new Promise<SseConnection>((resolve, reject) => {
    let received = '';
    let finished = false;
    const waiters = new Set<() => void>();
    const request = httpRequest(url, { method: options.method ?? 'GET', headers: options.headers ?? {} }, (response) => {
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        received += chunk;
        for (const wake of [...waiters]) {
          wake();
        }
      });
      const finish = (): void => {
        finished = true;
        for (const wake of [...waiters]) {
          wake();
        }
      };
      response.on('end', finish);
      response.on('close', finish);
      response.on('error', finish);
      resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        text: () => received,
        ended: () => finished,
        close: () => {
          request.destroy();
        },
        waitFor: (predicate, timeoutMs = 10_000) =>
          new Promise<string>((done, fail) => {
            const check = (): void => {
              if (predicate(received) || finished) {
                clearTimeout(timer);
                waiters.delete(check);
                done(received);
              }
            };
            const timer = setTimeout(() => {
              waiters.delete(check);
              fail(new Error(`SSE wait timed out; received so far: ${JSON.stringify(received.slice(0, 500))}`));
            }, timeoutMs);
            waiters.add(check);
            check();
          }),
      });
    });
    request.on('error', (error) => {
      if (!finished) {
        reject(error);
      }
    });
    request.end();
  });
}

export interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

export function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function newSessionId(): SessionId {
  return SessionIdSchema.parse(randomUUID());
}

export function streamingMessage(parentId: MessageId | null, id: MessageId = newMessageId()): SessionMessageRecord {
  return messageRecord({ id, parentId, role: 'assistant', status: 'streaming', content: '', modelProfileId: QWEN });
}

// pino 로그를 줄 단위 JSON 객체로 모으는 로거 (모든 레벨). 요청 로그(pino-http)와 러너 로그가 같은 로거를 쓴다
export interface CapturedLogs {
  readonly logger: Logger;
  readonly lines: Record<string, unknown>[];
  // 모든 줄을 하나의 문자열로 (sentinel 검색용)
  readonly text: () => string;
}

export function capturedLogs(): CapturedLogs {
  const lines: Record<string, unknown>[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      for (const line of chunk.toString('utf8').split('\n')) {
        if (line !== '') {
          const parsed: unknown = JSON.parse(line);
          if (typeof parsed === 'object' && parsed !== null) {
            lines.push(Object.fromEntries(Object.entries(parsed)));
          }
        }
      }
      callback();
    },
  });
  return { logger: pino({ level: 'debug' }, sink), lines, text: () => JSON.stringify(lines) };
}

// 풀에서 빌린 연결(트랜잭션)의 query를 가로챈다: 각 문장이 서버로 가기 직전에 beforeQuery(sql)를 await한다. 던지면 그 문장은 실행되지 않는다.
// drizzle이 이미 잡고 있는 풀 객체를 그 자리에서 바꾸므로 DI로 만든 저장소에도 적용된다. 반환값은 원래대로 되돌리는 함수다.
// pool.query(트랜잭션 밖 단일 문장)는 건드리지 않는다.
export function interceptTransactions(pool: DbClient['pool'], beforeQuery: (sql: string) => Promise<void> | void): () => void {
  const target: object = pool;
  const originalConnect: unknown = Reflect.get(target, 'connect');
  if (typeof originalConnect !== 'function') {
    throw new TypeError('pool.connect is not a function');
  }
  function queryText(first: unknown): string {
    if (typeof first === 'string') {
      return first;
    }
    if (typeof first === 'object' && first !== null && 'text' in first && typeof first.text === 'string') {
      return first.text;
    }
    return '';
  }
  Reflect.set(target, 'connect', async (...args: unknown[]): Promise<unknown> => {
    // 콜백 형태(connect(cb))는 쓰지 않는다 (drizzle은 Promise 형태만 쓴다)
    const client: unknown = await Reflect.apply(originalConnect, target, args);
    if (typeof client !== 'object' || client === null) {
      return client;
    }
    return new Proxy(client, {
      get(clientTarget, property) {
        const value: unknown = Reflect.get(clientTarget, property);
        if (typeof value !== 'function') {
          return value;
        }
        if (property === 'query') {
          return async (...queryArgs: unknown[]): Promise<unknown> => {
            await beforeQuery(queryText(queryArgs[0]));
            return Reflect.apply(value, clientTarget, queryArgs);
          };
        }
        return (...methodArgs: unknown[]): unknown => Reflect.apply(value, clientTarget, methodArgs);
      },
    });
  });
  return () => {
    // 인스턴스에 덮어쓴 속성을 지워 풀 클래스의 원래 메서드로 돌아간다
    Reflect.deleteProperty(target, 'connect');
  };
}

function isPool(value: unknown): value is DbClient['pool'] {
  return typeof value === 'object' && value !== null && 'connect' in value && 'query' in value && 'end' in value;
}

// 앱이 DI로 만든 DB 풀 (interceptTransactions에 넘긴다)
export function appPool(chatApp: ChatApp): DbClient['pool'] {
  const client: unknown = chatApp.app.get(DB_CLIENT);
  if (typeof client === 'object' && client !== null && 'pool' in client && isPool(client.pool)) {
    return client.pool;
  }
  throw new Error('DB_CLIENT has no pool');
}

function isEstimator(value: unknown): value is TokenEstimator {
  return typeof value === 'object' && value !== null && 'count' in value && typeof value.count === 'function' && 'method' in value;
}

// 앱이 부팅 시 로드한 토큰 추정기 (휴리스틱 또는 실제 토크나이저)
export function appEstimator(chatApp: ChatApp): TokenEstimator {
  const estimator: unknown = chatApp.app.get(TOKEN_ESTIMATOR);
  if (isEstimator(estimator)) {
    return estimator;
  }
  throw new Error('TOKEN_ESTIMATOR is not an estimator');
}
