import { MessageIdSchema, ModelProfileIdSchema } from '@lcc/shared';
import type { GenerationErrorCode, ModelListResponse, Session, SessionMessage } from '@lcc/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { UserEvent } from '@testing-library/user-event';
import type { QueryClient } from '@tanstack/react-query';
import { onTestFinished, vi } from 'vitest';

import type { createAppRouter } from '../src/router';
import { apiErrorResponse, jsonResponse, makeSession, makeSessionMessage, renderAppAt, stubAppApi } from './support';
import type { CharacterApiRequest } from './support';

// 채팅(I6b) 테스트 공통 헬퍼: SSE 프레임, 제어 가능한 스트림, 전송/스트림 대역 서버, 화면 조회 도우미.
// 예시 값만 쓴다 (실제 대화 내용 없음).

const encoder = new TextEncoder();

export function uuid(): string {
  return globalThis.crypto.randomUUID();
}

// SSE 프레임 하나 (이벤트 이름, JSON 데이터, 선택적 id)
export function sseFrame(event: string, data: unknown, id?: number): string {
  return `${id === undefined ? '' : `id: ${String(id)}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export interface MetaOverrides {
  readonly excludedCount?: number;
  readonly assistantMessageId?: string;
  readonly userMessageId?: string;
  readonly modelProfileId?: string;
}

// 테스트가 직접 쓰는 스트림 한 건: 프레임을 하나씩 밀어 넣어 중간 상태를 관찰한다
export interface StreamHandle {
  readonly generationId: string;
  // 이 스트림 요청에 연결된 취소 신호
  readonly signal: AbortSignal | undefined;
  // 원문 그대로 밀어 넣는다 (프레임을 임의 지점에서 쪼갤 때)
  readonly push: (text: string) => void;
  readonly meta: (overrides?: MetaOverrides) => void;
  readonly token: (text: string) => void;
  readonly done: (finishReason?: 'stop' | 'length') => void;
  readonly error: (code?: GenerationErrorCode) => void;
  readonly cancelled: () => void;
  readonly blocked: () => void;
  // 종료 이벤트 없이 정상 종료
  readonly close: () => void;
  // 연결 끊김
  readonly fail: () => void;
}

function createStream(request: CharacterApiRequest, generationId: string): { readonly handle: StreamHandle; readonly response: Response } {
  let source: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      source = controller;
    },
  });
  let offset = 0;
  const push = (text: string): void => {
    source?.enqueue(encoder.encode(text));
  };
  const handle: StreamHandle = {
    generationId,
    signal: request.signal,
    push,
    meta: (overrides = {}) => {
      push(
        sseFrame('meta', {
          generationId,
          userMessageId: overrides.userMessageId ?? uuid(),
          assistantMessageId: overrides.assistantMessageId ?? generationId,
          modelProfileId: overrides.modelProfileId ?? 'qwen3-8b',
          context: { truncated: (overrides.excludedCount ?? 0) > 0, excludedCount: overrides.excludedCount ?? 0, firstIncludedMessageId: null },
        }),
      );
    },
    token: (text) => {
      push(sseFrame('token', { text }, offset));
      offset += 1;
    },
    done: (finishReason = 'stop') => {
      push(sseFrame('done', { finishReason, promptTokens: 12, completionTokens: 3 }, offset));
      offset += 1;
    },
    error: (code = 'internal') => {
      push(sseFrame('error', { code, message: 'generation failed' }, offset));
      offset += 1;
    },
    cancelled: () => {
      push(sseFrame('cancelled', {}, offset));
      offset += 1;
    },
    blocked: () => {
      push(sseFrame('blocked', { reason: 'example' }, offset));
      offset += 1;
    },
    close: () => {
      source?.close();
    },
    fail: () => {
      source?.error(new TypeError('network error'));
    },
  };
  return { handle, response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }) };
}

export interface SettlePatch {
  readonly status?: SessionMessage['status'];
  readonly content?: string;
  readonly finishReason?: SessionMessage['finishReason'];
  readonly errorCode?: SessionMessage['errorCode'];
}

export interface ChatPostRequest {
  readonly request: CharacterApiRequest;
  // Idempotency-Key 헤더 값
  readonly key: string | undefined;
  readonly content: unknown;
}

export type PostStep = (post: ChatPostRequest) => Response | Promise<Response>;

type AppApi = ReturnType<typeof stubAppApi>;

// 전송(POST /api/sessions/:id/messages)과 스트림(GET /api/generations/:id/stream) 대역 서버.
// 기본 동작: POST는 202로 받아들이고 메모리 목록에 사용자 메시지와 streaming assistant(리프)를 더한다.
// 스트림은 StreamHandle로 테스트가 직접 이벤트를 밀어 넣는다.
export function createChatBackend() {
  const posts: ChatPostRequest[] = [];
  const streamRequests: CharacterApiRequest[] = [];
  const streams: StreamHandle[] = [];
  const postSteps: PostStep[] = [];
  const streamSteps: ((request: CharacterApiRequest) => Response)[] = [];
  let api: AppApi | undefined;

  const listOf = (sessionId: string): SessionMessage[] => {
    if (api === undefined) {
      throw new Error('backend is not bound to an app api');
    }
    const key = sessionId.toLowerCase();
    const existing = api.messages.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created: SessionMessage[] = [];
    api.messages.set(key, created);
    return created;
  };

  // 서버가 전송을 받아들인 것처럼 목록을 바꾸고 202 응답을 만든다
  const accept = (sessionId: string, content: string): Response => {
    const list = listOf(sessionId);
    const userMessageId = MessageIdSchema.parse(uuid());
    const assistantMessageId = MessageIdSchema.parse(uuid());
    list.push(
      makeSessionMessage({ id: userMessageId, parentId: list.at(-1)?.id ?? null, role: 'user', content }),
      makeSessionMessage({ id: assistantMessageId, parentId: userMessageId, role: 'assistant', content: '', status: 'streaming', modelProfileId: ModelProfileIdSchema.parse('qwen3-8b') }),
    );
    return jsonResponse({ generationId: assistantMessageId, userMessageId, assistantMessageId }, 202);
  };

  const settle = (sessionId: string, assistantMessageId: string, patch: SettlePatch): void => {
    const list = listOf(sessionId);
    const index = list.findIndex((message) => message.id === assistantMessageId);
    const current = list[index];
    if (current === undefined) {
      throw new Error(`message ${assistantMessageId} not found`);
    }
    list[index] = { ...current, ...patch };
  };

  const intercept = (request: CharacterApiRequest): Response | Promise<Response> | undefined => {
    const url = new URL(request.path, 'http://localhost');
    const segments = url.pathname.split('/');
    if (request.method === 'POST' && segments[1] === 'api' && segments[2] === 'sessions' && segments[4] === 'messages') {
      const body: unknown = request.body;
      const content: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, 'content') : undefined;
      const post: ChatPostRequest = { request, key: request.headers['idempotency-key'], content };
      posts.push(post);
      const step = postSteps.shift();
      if (step !== undefined) {
        return step(post);
      }
      return accept(segments[3] ?? '', typeof content === 'string' ? content : '');
    }
    if (request.method === 'GET' && segments[1] === 'api' && segments[2] === 'generations' && segments[4] === 'stream') {
      streamRequests.push(request);
      const step = streamSteps.shift();
      if (step !== undefined) {
        return step(request);
      }
      const { handle, response } = createStream(request, segments[3] ?? '');
      streams.push(handle);
      return response;
    }
    return undefined;
  };

  return {
    posts,
    streams,
    streamRequests,
    intercept,
    bind: (target: AppApi): void => {
      api = target;
    },
    // 다음 POST들을 이 순서대로 처리한다 (큐가 비면 기본 동작)
    queuePost: (...steps: readonly PostStep[]): void => {
      postSteps.push(...steps);
    },
    // 다음 스트림 요청들을 이 순서대로 처리한다 (큐가 비면 제어 가능한 스트림)
    queueStream: (...steps: readonly ((request: CharacterApiRequest) => Response)[]): void => {
      streamSteps.push(...steps);
    },
    accept,
    settle,
    // index번째 스트림이 열릴 때까지 기다린다
    nextStream: async (index = 0): Promise<StreamHandle> => {
      await waitFor(() => {
        if (streams.length <= index) {
          throw new Error(`stream #${String(index)} is not open yet (${String(streams.length)} open)`);
        }
      });
      const handle = streams[index];
      if (handle === undefined) {
        throw new Error('stream handle missing');
      }
      return handle;
    },
  };
}

export type ChatBackend = ReturnType<typeof createChatBackend>;

export const GENERATION_NOT_FOUND_STEP = (): Response => apiErrorResponse(404, 'GENERATION_NOT_FOUND', 'Generation not found');

export interface OpenChatOptions {
  readonly session?: Partial<Omit<Session, 'character' | 'characterVersion'>>;
  readonly messages?: readonly SessionMessage[];
  readonly models?: ModelListResponse;
  // StrictMode(효과 이중 실행)로 그린다
  readonly strictMode?: boolean;
  // 화면을 그리기 직전에 쿼리 캐시를 채운다 (마운트 시점에 메시지가 이미 있는 경우)
  readonly seed?: (queryClient: QueryClient, session: Session) => void;
  // 화면을 그리기 전에 백엔드를 준비한다 (예: 첫 스트림 요청을 404로 만들기)
  readonly prepare?: (backend: ChatBackend, session: Session) => void;
  // 백엔드보다 먼저 요청을 가로챈다 (undefined면 백엔드가 처리)
  readonly interceptApi?: (request: CharacterApiRequest) => Response | Promise<Response> | undefined;
}

export const COMPOSER_NAME = '메시지';
export const SEND_NAME = '보내기';

// 대화 화면을 열고 입력창이 나타날 때까지 기다린다
export interface OpenChatResult {
  readonly user: UserEvent;
  readonly api: AppApi;
  readonly backend: ChatBackend;
  readonly session: Session;
  readonly queryClient: QueryClient;
  readonly router: ReturnType<typeof createAppRouter>;
  readonly unmount: () => void;
  // 서버 목록의 assistant 메시지를 바꾼다 (이 대화 기준)
  readonly settle: (assistantMessageId: string, patch: SettlePatch) => void;
}

export async function openChat(options: OpenChatOptions = {}): Promise<OpenChatResult> {
  const backend = createChatBackend();
  const user = userEvent.setup();
  const session = makeSession({ title: '나의 대화', ...options.session, character: { name: '예시 캐릭터' } });
  const api = stubAppApi([], {
    sessions: [session],
    messages: { [session.id]: options.messages ?? [] },
    ...(options.models === undefined ? {} : { models: options.models }),
    interceptApi: (request) => options.interceptApi?.(request) ?? backend.intercept(request),
  });
  backend.bind(api);
  options.prepare?.(backend, session);
  const rendered = await renderAppAt(`/sessions/${session.id}`, {}, {
    strictMode: options.strictMode === true,
    ...(options.seed === undefined ? {} : { seed: (client: QueryClient) => options.seed?.(client, session) }),
  });
  await screen.findByRole('textbox', { name: COMPOSER_NAME });
  // renderAppAt이 설치한 빈 scrollTo를 호출 기록을 볼 수 있는 대역으로 바꾼다
  scrollSpy = vi.fn<Window['scrollTo']>();
  vi.stubGlobal('scrollTo', scrollSpy);
  return {
    user,
    api,
    backend,
    session,
    queryClient: rendered.queryClient,
    router: rendered.router,
    unmount: rendered.unmount,
    settle: (assistantMessageId, patch) => {
      backend.settle(session.id, assistantMessageId, patch);
    },
  };
}

export function composer(): HTMLTextAreaElement {
  const element = screen.getByRole('textbox', { name: COMPOSER_NAME });
  if (!(element instanceof HTMLTextAreaElement)) {
    throw new Error('composer is not a textarea');
  }
  return element;
}

export function sendButton(): HTMLButtonElement {
  const element = screen.getByRole('button', { name: SEND_NAME });
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error('send button is not a button');
  }
  return element;
}

export function isSendBlocked(): boolean {
  return sendButton().getAttribute('aria-disabled') === 'true';
}

// aria-describedby가 가리키는 요소들의 텍스트
export function describedText(element: HTMLElement): readonly string[] {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter((id) => id !== '')
    .map((id) => document.getElementById(id)?.textContent ?? '');
}

// 메시지 목록의 항목 (data-message-id, data-status 포함)
export function messageItems(): readonly HTMLElement[] {
  const list = screen.queryByRole('list', { name: '메시지 목록' });
  return list === null ? [] : Array.from(list.querySelectorAll<HTMLElement>(':scope > li'));
}

export function messageItemById(id: string): HTMLElement | undefined {
  return messageItems().find((item) => item.dataset['messageId'] === id);
}

// 응답 완료/실패를 알리는 polite 영역 (채팅 영역의 sr-only 상태)
export function announcementRegion(): HTMLElement {
  const regions = screen.getAllByRole('status').filter((element) => element.classList.contains('sr-only'));
  const [region] = regions;
  if (regions.length !== 1 || region === undefined) {
    throw new Error(`expected exactly one announcement region, found ${String(regions.length)}`);
  }
  return region;
}

export interface ScrollMetrics {
  readonly innerHeight: number;
  readonly scrollY: number;
  // 숫자 또는 호출 시점의 값을 돌려주는 함수 (목록 항목 수에 비례하는 높이를 흉내 낼 때)
  readonly scrollHeight: number | (() => number);
}

// jsdom은 레이아웃이 없으므로 스크롤 치수를 직접 정한다. 테스트가 끝나면 원래대로 되돌린다.
export function setScrollMetrics(metrics: ScrollMetrics): void {
  const root = document.documentElement;
  const windowDescriptors = new Map<string, PropertyDescriptor | undefined>([
    ['innerHeight', Object.getOwnPropertyDescriptor(window, 'innerHeight')],
    ['scrollY', Object.getOwnPropertyDescriptor(window, 'scrollY')],
  ]);
  const rootDescriptor = Object.getOwnPropertyDescriptor(root, 'scrollHeight');
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: metrics.innerHeight });
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: metrics.scrollY });
  Object.defineProperty(root, 'scrollHeight', {
    configurable: true,
    get: () => (typeof metrics.scrollHeight === 'number' ? metrics.scrollHeight : metrics.scrollHeight()),
  });
  onTestFinished(() => {
    for (const [name, descriptor] of windowDescriptors) {
      if (descriptor === undefined) {
        Reflect.deleteProperty(window, name);
      } else {
        Object.defineProperty(window, name, descriptor);
      }
    }
    if (rootDescriptor === undefined) {
      Reflect.deleteProperty(root, 'scrollHeight');
    } else {
      Object.defineProperty(root, 'scrollHeight', rootDescriptor);
    }
  });
}

let scrollSpy = vi.fn<Window['scrollTo']>();

// window.scrollTo 대역 (openChat이 설치한다)
export function scrollToMock() {
  return scrollSpy;
}

// 서버가 지금 돌려줄 최신 페이지 응답 (기본 50개). 응답을 직접 붙잡았다가 풀어 줄 때 쓴다
export function latestPageResponse(api: AppApi, sessionId: string, limit = 50): Response {
  const all = api.messages.get(sessionId.toLowerCase()) ?? [];
  const start = Math.max(0, all.length - limit);
  const items = all.slice(start);
  return jsonResponse({ items, nextBefore: start > 0 ? (items[0]?.id ?? null) : null });
}

// 세션 메시지 첫 페이지 요청인지 (쿼리 없는 GET)
export function isLatestPageRequest(request: CharacterApiRequest, sessionId: string): boolean {
  return request.method === 'GET' && request.path === `/api/sessions/${sessionId}/messages`;
}
