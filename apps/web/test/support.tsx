import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import type {
  ApiError,
  Character,
  CharacterSummary,
  CharacterTokenEstimate,
  CharacterVersion,
  HealthResponse,
  ModelListItem,
  ModelListResponse,
  Persona,
  Session,
  SessionMessage,
  SessionSummary,
} from '@lcc/shared';
import {
  CHARACTER_DEFINITION_TOKEN_BUDGET,
  CHARACTER_DESCRIPTION_PREVIEW_LENGTH,
  CharacterIdSchema,
  CharacterTokenEstimateRequestSchema,
  CharacterVersionIdSchema,
  CreateCharacterRequestSchema,
  CreatePersonaRequestSchema,
  CreateSessionRequestSchema,
  ModelListItemSchema,
  ModelListResponseSchema,
  ModelProfileIdSchema,
  PersonaIdSchema,
  PublishCharacterVersionRequestSchema,
  SESSION_MESSAGE_PREVIEW_LENGTH,
  SessionMessageSchema,
  SessionSchema,
  SessionSummarySchema,
  UpdateCharacterRequestSchema,
  UpdatePersonaRequestSchema,
  UpdateSessionRequestSchema,
} from '@lcc/shared';
import { StrictMode } from 'react';
import type { ReactElement } from 'react';
import { vi } from 'vitest';

import { createAppRouter } from '../src/router';

// web 테스트 공통 헬퍼

export function renderWithQuery(ui: ReactElement): RenderResult & { readonly queryClient: QueryClient } {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const result = render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
  return Object.assign(result, { queryClient });
}

// 실제 앱과 같은 라우트 트리(createAppRouter)를 메모리 히스토리로 렌더링한다.
// 초기 로드를 마친 뒤 렌더링하므로 반환 직후 첫 화면을 바로 조회할 수 있다.
// queryDefaults: 기본 쿼리 옵션을 덮어쓴다 (예: 화면의 retry 설정이 QueryClient 기본 재시도를 어떻게 다루는지 볼 때)
export async function renderAppAt(
  path: string,
  queryDefaults: { readonly retry?: boolean | number; readonly retryDelay?: number } = {},
  // StrictMode로 감싸 효과가 두 번 실행(마운트-해제-마운트)되는 개발 환경을 흉내 낸다
  renderOptions: { readonly strictMode?: boolean; readonly seed?: (queryClient: QueryClient) => void } = {},
): Promise<RenderResult & { readonly queryClient: QueryClient; readonly router: ReturnType<typeof createAppRouter> }> {
  // jsdom은 window.scrollTo를 구현하지 않아 라우터의 스크롤 복원이 경고를 쏟아낸다. 빈 함수로 대체한다 (setup이 매 테스트 뒤 복원).
  vi.stubGlobal('scrollTo', vi.fn());
  // retryDelay 0: 쿼리가 자체 retry 옵션을 가진 화면(캐릭터 상세/편집)도 재시도를 기다리지 않고 빠르게 끝난다
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0, gcTime: 0, ...queryDefaults } } });
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter({ queryClient, history });
  await router.load();
  // 화면을 그리기 직전에 캐시를 채운다 (마운트 시점에 이미 데이터가 있는 경우)
  renderOptions.seed?.(queryClient);
  const tree = (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  const result = render(renderOptions.strictMode === true ? <StrictMode>{tree}</StrictMode> : tree);
  return Object.assign(result, { queryClient, router });
}

// 호출되면 안 되는 화면용 fetch 대역: 호출 시 거부하고, 호출 횟수는 mock으로 확인한다
export function stubNoFetch() {
  return stubFetch(() => Promise.reject(new Error('unexpected fetch call')));
}

export function healthResponse(overrides: Partial<HealthResponse['components']> & { readonly status?: HealthResponse['status'] } = {}): HealthResponse {
  const { status, ...components } = overrides;
  return {
    status: status ?? 'ok',
    checkedAt: '2026-11-29T03:04:05.000Z',
    components: {
      postgres: { status: 'up', latencyMs: 3 },
      kafka: { status: 'up', latencyMs: 12 },
      ollama: {
        status: 'up',
        latencyMs: 8,
        version: '0.30.1',
        models: [
          { profileId: ModelProfileIdSchema.parse('qwen3-8b'), model: 'qwen3:8b', kind: 'chat', installed: true, isDefault: true },
          { profileId: ModelProfileIdSchema.parse('exaone-3.5-7.8b'), model: 'exaone3.5:7.8b', kind: 'chat', installed: false, isDefault: false },
          { profileId: ModelProfileIdSchema.parse('bge-m3'), model: 'bge-m3', kind: 'embed', installed: true, isDefault: true },
        ],
      },
      reranker: { status: 'disabled', provider: 'noop' },
      imageGenerator: { status: 'not-installed', provider: 'mflux', detail: 'tools/image-gen/.venv/bin/mflux-generate-flux2 not found; run make setup' },
      ...components,
    },
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

// fetch 대역: 호출마다 큐에 넣은 동작을 순서대로 실행하고, 큐가 비면 마지막 동작을 반복한다
export type FetchStep = () => Promise<Response>;

export function stubFetch(...steps: readonly FetchStep[]) {
  let index = 0;
  const fetchMock = vi.fn<typeof fetch>((): Promise<Response> => {
    const step = steps[Math.min(index, steps.length - 1)];
    index += 1;
    if (step === undefined) {
      return Promise.reject(new Error('stubFetch needs at least one step'));
    }
    return step();
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export const respondWith = (body: unknown, status = 200): FetchStep => () => Promise.resolve(jsonResponse(body, status));
export const failWithNetworkError: FetchStep = () => Promise.reject(new TypeError('Failed to fetch'));

// 요소를 버튼으로 좁힌다 (단언 없이 instanceof로 검사)
export function asButton(element: HTMLElement): HTMLButtonElement {
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error('element is not a button');
  }
  return element;
}

export function parentOf(element: HTMLElement): HTMLElement {
  const parent = element.parentElement;
  if (parent === null) {
    throw new Error('element has no parent');
  }
  return parent;
}

// 아직 끝나지 않은 비동기 동작 (요청 중 상태를 관찰할 때 쓴다)
export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export function apiErrorResponse(status: number, code: string, message: string, details?: ApiError['error']['details']): Response {
  const body: ApiError = { error: { code, message, ...(details === undefined ? {} : { details }) } };
  return jsonResponse(body, status);
}

let personaSequence = 0;

export function makePersona(overrides: Partial<Persona> = {}): Persona {
  personaSequence += 1;
  return {
    id: PersonaIdSchema.parse(globalThis.crypto.randomUUID()),
    name: `예시 페르소나 ${String(personaSequence)}`,
    description: '',
    isDefault: false,
    sessionCount: 0,
    createdAt: '2026-01-02T03:04:05.000Z',
    updatedAt: '2026-01-02T03:04:05.000Z',
    ...overrides,
  };
}

export interface PersonaApiRequest {
  readonly method: string;
  readonly path: string;
  // 소문자 이름의 요청 헤더
  readonly headers: Readonly<Record<string, string>>;
  // JSON 본문 (본문이 없으면 undefined)
  readonly body: unknown;
}

export interface PersonaApiOptions {
  // 요청을 가로채 직접 응답한다. undefined를 돌려주면 기본 동작(메모리 서버)이 처리한다.
  readonly intercept?: (request: PersonaApiRequest) => Response | Promise<Response> | undefined;
}

// /api/personas 대역 서버: 메모리에 페르소나를 두고 GET/POST/PATCH/DELETE를 서버 규칙(기본 하나, 404, 검증)대로 처리한다
export function stubPersonaApi(initial: readonly Persona[] = [], options: PersonaApiOptions = {}) {
  const state: Persona[] = [...initial];
  const requests: PersonaApiRequest[] = [];

  const handle = (request: PersonaApiRequest): Response => {
    const { method, path, body } = request;
    const id = path.split('/')[3];
    if (path === '/api/personas' && method === 'GET') {
      return jsonResponse({ items: state });
    }
    if (path === '/api/personas' && method === 'POST') {
      const parsed = CreatePersonaRequestSchema.safeParse(body);
      if (!parsed.success) {
        return apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed');
      }
      const created = makePersona({ name: parsed.data.name, description: parsed.data.description, isDefault: parsed.data.isDefault });
      if (created.isDefault) {
        state.forEach((item, index) => {
          state[index] = { ...item, isDefault: false };
        });
      }
      state.push(created);
      return jsonResponse(created, 201);
    }
    const index = state.findIndex((item) => item.id === id);
    if (id === undefined || index < 0) {
      return apiErrorResponse(404, 'NOT_FOUND', 'Persona not found');
    }
    const current = state[index];
    if (method === 'PATCH' && current !== undefined) {
      const parsed = UpdatePersonaRequestSchema.safeParse(body);
      if (!parsed.success) {
        return apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed');
      }
      if (parsed.data.isDefault === true) {
        state.forEach((item, position) => {
          state[position] = { ...item, isDefault: false };
        });
      }
      const updated: Persona = {
        ...current,
        ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }),
        ...(parsed.data.description === undefined ? {} : { description: parsed.data.description }),
        ...(parsed.data.isDefault === undefined ? {} : { isDefault: parsed.data.isDefault }),
      };
      state[index] = updated;
      return jsonResponse(updated);
    }
    if (method === 'DELETE') {
      state.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    return apiErrorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
  };

  const fetchMock = vi.fn<typeof fetch>((input, init): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const rawBody: unknown = init?.body;
    const request: PersonaApiRequest = {
      method: init?.method ?? 'GET',
      path: url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof rawBody === 'string' ? JSON.parse(rawBody) : undefined,
    };
    requests.push(request);
    const intercepted = options.intercept?.(request);
    return Promise.resolve(intercepted ?? handle(request));
  });
  vi.stubGlobal('fetch', fetchMock);

  return {
    fetchMock,
    requests,
    state,
    // GET 이외의 요청만
    mutations: (): readonly PersonaApiRequest[] => requests.filter((request) => request.method !== 'GET'),
  };
}

// --- 캐릭터 ---

let characterSequence = 0;

export type CharacterOverrides = Partial<Omit<Character, 'currentVersion'>> & {
  readonly currentVersion?: Partial<CharacterVersion>;
};

// 예시 값으로만 만든 캐릭터 (버전 1, 한국어, 내용은 모두 비어 있다)
export function makeCharacter(overrides: CharacterOverrides = {}): Character {
  characterSequence += 1;
  const { currentVersion, ...rest } = overrides;
  return {
    id: CharacterIdSchema.parse(globalThis.crypto.randomUUID()),
    name: `예시 캐릭터 ${String(characterSequence)}`,
    sessionCount: 0,
    createdAt: '2026-01-02T03:04:05.000Z',
    updatedAt: '2026-01-02T03:04:05.000Z',
    currentVersion: {
      id: CharacterVersionIdSchema.parse(globalThis.crypto.randomUUID()),
      versionNo: 1,
      lang: 'ko',
      description: '',
      personality: '',
      scenario: '',
      greeting: '',
      alternateGreetings: [],
      exampleDialogs: [],
      systemPrompt: '',
      postHistoryInstructions: '',
      createdAt: '2026-01-02T03:04:05.000Z',
      ...currentVersion,
    },
    ...rest,
  };
}

// 서버의 목록 항목 규칙: 설명 앞 CHARACTER_DESCRIPTION_PREVIEW_LENGTH자
export function summaryOf(character: Character): CharacterSummary {
  return {
    id: character.id,
    name: character.name,
    descriptionPreview: Array.from(character.currentVersion.description).slice(0, CHARACTER_DESCRIPTION_PREVIEW_LENGTH).join(''),
    lang: character.currentVersion.lang,
    versionNo: character.currentVersion.versionNo,
    updatedAt: character.updatedAt,
  };
}

export function makeCharacterSummary(overrides: Partial<CharacterSummary> = {}): CharacterSummary {
  characterSequence += 1;
  return {
    id: CharacterIdSchema.parse(globalThis.crypto.randomUUID()),
    name: `예시 캐릭터 ${String(characterSequence)}`,
    descriptionPreview: '',
    lang: 'ko',
    versionNo: 1,
    updatedAt: '2026-01-02T03:04:05.000Z',
    ...overrides,
  };
}

export interface CharacterApiRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  // 요청에 연결된 취소 신호 (취소 여부를 확인하는 테스트용)
  readonly signal: AbortSignal | undefined;
}

export interface CharacterApiOptions {
  // 요청을 가로채 직접 응답한다. undefined를 돌려주면 기본 동작(메모리 서버)이 처리한다.
  readonly intercept?: (request: CharacterApiRequest) => Response | Promise<Response> | undefined;
  // 토큰 추정 응답을 정한다 (기본: 입력 글자 수 합계를 토큰 수로 보는 tokenizer 방식)
  readonly estimate?: (request: Readonly<Record<string, unknown>>) => CharacterTokenEstimate;
}

function validationFailed(error: { readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message: string }[] }): Response {
  return apiErrorResponse(
    400,
    'VALIDATION_FAILED',
    'Request validation failed',
    error.issues.map((issue) => ({ path: issue.path.map((segment) => String(segment)).join('.'), message: issue.message })),
  );
}

function characterCount(value: unknown): number {
  if (typeof value === 'string') {
    return value.length;
  }
  if (Array.isArray(value)) {
    return value.reduce<number>((sum, item) => sum + characterCount(item), 0);
  }
  return 0;
}

// /api/characters 대역 서버: 메모리에 캐릭터를 두고 서버 규칙(공유 스키마 검증, 버전 번호 충돌 409, 삭제된 캐릭터 404)을 따른다
export function stubCharacterApi(initial: readonly Character[] = [], options: CharacterApiOptions = {}) {
  const state: Character[] = [...initial];
  const deleted = new Set<string>();
  const requests: CharacterApiRequest[] = [];
  let clock = 0;
  // 호출할 때마다 커지는 가짜 시각 (실제 시계/가짜 타이머와 무관하게 정렬과 비교가 안정적이다)
  const tick = (): string => {
    clock += 1;
    return new Date(Date.UTC(2026, 10, 29, 0, 0, clock)).toISOString();
  };
  const notFound = (): Response => apiErrorResponse(404, 'NOT_FOUND', 'Character not found');

  const handle = (request: CharacterApiRequest): Response => {
    const { method, path, body } = request;
    const segments = path.split('/');
    // ['', 'api', 'characters', id?, 'versions'?]. 서버(uuid 비교)처럼 대소문자를 구분하지 않는다.
    const id = segments[3]?.toLowerCase();
    const sub = segments[4];

    if (path === '/api/characters' && method === 'GET') {
      const items = [...state]
        .sort((a, b) => (a.updatedAt === b.updatedAt ? a.id.localeCompare(b.id) : b.updatedAt.localeCompare(a.updatedAt)))
        .map(summaryOf);
      return jsonResponse({ items });
    }
    if (path === '/api/characters' && method === 'POST') {
      const parsed = CreateCharacterRequestSchema.safeParse(body);
      if (!parsed.success) {
        return validationFailed(parsed.error);
      }
      const now = tick();
      const { name, ...content } = parsed.data;
      const created = makeCharacter({ name, createdAt: now, updatedAt: now, currentVersion: { ...content, createdAt: now } });
      state.push(created);
      return jsonResponse(created, 201);
    }
    if (path === '/api/characters/token-estimate' && method === 'POST') {
      const parsed = CharacterTokenEstimateRequestSchema.safeParse(body);
      if (!parsed.success) {
        return validationFailed(parsed.error);
      }
      const estimate = options.estimate?.(parsed.data) ?? {
        tokens: Object.values(parsed.data).reduce<number>((sum, value) => sum + characterCount(value), 0),
        method: 'tokenizer',
        tokenizer: 'Qwen/Qwen3-8B',
        budget: CHARACTER_DEFINITION_TOKEN_BUDGET,
      };
      return jsonResponse(estimate);
    }

    if (id === undefined) {
      return apiErrorResponse(404, 'NOT_FOUND', 'Not found');
    }
    const index = state.findIndex((item) => item.id === id);
    const current = state[index];
    if (method === 'GET' && sub === undefined) {
      return current === undefined || deleted.has(id) ? notFound() : jsonResponse(current);
    }
    if (method === 'PATCH' && sub === undefined) {
      const parsed = UpdateCharacterRequestSchema.safeParse(body);
      if (!parsed.success) {
        return validationFailed(parsed.error);
      }
      if (current === undefined || deleted.has(id) || parsed.data.name === undefined) {
        return notFound();
      }
      const updated: Character = { ...current, name: parsed.data.name, updatedAt: tick() };
      state[index] = updated;
      return jsonResponse(updated);
    }
    if (method === 'DELETE' && sub === undefined) {
      if (current === undefined || deleted.has(id)) {
        return notFound();
      }
      deleted.add(id);
      state.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && sub === 'versions') {
      const parsed = PublishCharacterVersionRequestSchema.safeParse(body);
      if (!parsed.success) {
        return validationFailed(parsed.error);
      }
      if (current === undefined || deleted.has(id)) {
        return notFound();
      }
      if (parsed.data.baseVersionNo !== current.currentVersion.versionNo) {
        return apiErrorResponse(409, 'CONFLICT', 'Character version is out of date');
      }
      const { baseVersionNo, ...content } = parsed.data;
      const now = tick();
      const updated: Character = {
        ...current,
        updatedAt: now,
        currentVersion: {
          ...content,
          id: CharacterVersionIdSchema.parse(globalThis.crypto.randomUUID()),
          versionNo: baseVersionNo + 1,
          createdAt: now,
        },
      };
      state[index] = updated;
      return jsonResponse(updated, 201);
    }
    return apiErrorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
  };

  const fetchMock = vi.fn<typeof fetch>((input, init): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const rawBody: unknown = init?.body;
    const request: CharacterApiRequest = {
      method: init?.method ?? 'GET',
      path: url,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof rawBody === 'string' ? JSON.parse(rawBody) : undefined,
      signal: init?.signal ?? undefined,
    };
    requests.push(request);
    const response = Promise.resolve(options.intercept?.(request) ?? handle(request));
    const { signal } = request;
    if (signal === undefined) {
      return response;
    }
    // 실제 fetch처럼 취소되면 AbortError로 거부한다
    return new Promise<Response>((resolve, reject) => {
      const abort = () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };
      if (signal.aborted) {
        abort();
        return;
      }
      signal.addEventListener('abort', abort, { once: true });
      response.then(resolve, reject);
    });
  });
  vi.stubGlobal('fetch', fetchMock);

  return {
    fetchMock,
    requests,
    state,
    // "METHOD /path" 목록 (호출 순서 확인용)
    calls: (): readonly string[] => requests.map((request) => `${request.method} ${request.path}`),
    // 저장 요청(GET 이외)만. 토큰 추정은 POST이지만 아무것도 저장하지 않으므로 뺀다 (estimates()로 따로 본다).
    mutations: (): readonly CharacterApiRequest[] =>
      requests.filter((request) => request.method !== 'GET' && request.path !== '/api/characters/token-estimate'),
    // 토큰 추정 요청만
    estimates: (): readonly CharacterApiRequest[] => requests.filter((request) => request.path === '/api/characters/token-estimate'),
    // 서버 쪽에서 다른 사용자가 먼저 저장한 것처럼 현재 버전을 올린다 (409 상황을 만든다)
    publishElsewhere: (id: string, content: Partial<CharacterVersion> = {}): Character => {
      const index = state.findIndex((item) => item.id === id);
      const current = state[index];
      if (current === undefined) {
        throw new Error(`character ${id} not found`);
      }
      const now = tick();
      const updated: Character = {
        ...current,
        updatedAt: now,
        currentVersion: {
          ...current.currentVersion,
          description: '다른 곳에서 저장한 설명',
          ...content,
          id: CharacterVersionIdSchema.parse(globalThis.crypto.randomUUID()),
          versionNo: current.currentVersion.versionNo + 1,
          createdAt: now,
        },
      };
      state[index] = updated;
      return updated;
    },
    // 서버 쪽에서 캐릭터를 삭제한 것처럼 처리한다 (이후 모든 요청은 404)
    deleteElsewhere: (id: string): void => {
      const index = state.findIndex((item) => item.id === id);
      deleted.add(id);
      if (index >= 0) {
        state.splice(index, 1);
      }
    },
  };
}

// --- 대화(세션)와 모델 ---

let sessionSequence = 0;

export type SessionOverrides = Partial<Omit<Session, 'character' | 'characterVersion'>> & {
  readonly character?: Partial<Session['character']>;
  readonly characterVersion?: Partial<Session['characterVersion']>;
};

// 예시 값으로만 만든 대화 (스키마로 검증한다). 제목은 기본이 ''(= 기본 제목 표시), 페르소나는 없음.
export function makeSession(overrides: SessionOverrides = {}): Session {
  sessionSequence += 1;
  const { character, characterVersion, ...rest } = overrides;
  return SessionSchema.parse({
    id: globalThis.crypto.randomUUID(),
    title: '',
    character: { id: globalThis.crypto.randomUUID(), name: `예시 캐릭터 ${String(sessionSequence)}`, ...character },
    characterVersion: { id: globalThis.crypto.randomUUID(), versionNo: 1, lang: 'ko', ...characterVersion },
    persona: null,
    modelProfileId: 'qwen3-8b',
    greetingIndex: 0,
    lastActiveAt: '2026-03-04T05:06:07.000Z',
    createdAt: '2026-03-04T05:06:07.000Z',
    ...rest,
  });
}

export type SessionSummaryOverrides = Partial<Omit<SessionSummary, 'character' | 'characterVersion'>> & {
  readonly character?: Partial<SessionSummary['character']>;
  readonly characterVersion?: Partial<SessionSummary['characterVersion']>;
};

export function makeSessionSummary(overrides: SessionSummaryOverrides = {}): SessionSummary {
  sessionSequence += 1;
  const { character, characterVersion, ...rest } = overrides;
  return SessionSummarySchema.parse({
    id: globalThis.crypto.randomUUID(),
    title: '',
    character: { id: globalThis.crypto.randomUUID(), name: `예시 캐릭터 ${String(sessionSequence)}`, ...character },
    characterVersion: { id: globalThis.crypto.randomUUID(), versionNo: 1, lang: 'ko', ...characterVersion },
    persona: null,
    modelProfileId: 'qwen3-8b',
    lastMessagePreview: null,
    lastActiveAt: '2026-03-04T05:06:07.000Z',
    createdAt: '2026-03-04T05:06:07.000Z',
    ...rest,
  });
}

// 대화의 메시지 (기본: 첫 인사처럼 보이는 assistant 메시지)
export function makeSessionMessage(overrides: Partial<SessionMessage> = {}): SessionMessage {
  return SessionMessageSchema.parse({
    id: globalThis.crypto.randomUUID(),
    parentId: null,
    role: 'assistant',
    content: '',
    status: 'complete',
    modelProfileId: null,
    // I6a 계약: 서버는 두 필드를 항상 보낸다 (스키마는 누락을 거부한다)
    finishReason: null,
    errorCode: null,
    createdAt: '2026-03-04T05:06:07.000Z',
    editedAt: null,
    ...overrides,
  });
}

// 모델 항목 (스키마로 검증한다). 기본: 설치된 chat 프로필
export function makeModelItem(overrides: Partial<ModelListItem> = {}): ModelListItem {
  return ModelListItemSchema.parse({
    profileId: 'qwen3-8b',
    model: 'qwen3:8b',
    kind: 'chat',
    purposes: ['chat', 'summarize'],
    installed: true,
    isDefault: false,
    ...overrides,
  });
}

// /api/models 응답 예시: 기본 chat 모델(설치됨), 미설치 chat 모델, summarize 전용 프로필, embed 프로필
export function makeModels(overrides: Partial<ModelListResponse> = {}): ModelListResponse {
  return ModelListResponseSchema.parse({
    ollama: { status: 'up' },
    defaultChatProfileId: 'qwen3-8b',
    items: [
      makeModelItem({ profileId: ModelProfileIdSchema.parse('qwen3-8b'), isDefault: true }),
      makeModelItem({ profileId: ModelProfileIdSchema.parse('exaone-3.5-7.8b'), model: 'exaone3.5:7.8b', purposes: ['chat'], installed: false }),
      makeModelItem({ profileId: ModelProfileIdSchema.parse('summary-only'), model: 'summary:1b', purposes: ['summarize'], installed: true }),
      makeModelItem({ profileId: ModelProfileIdSchema.parse('bge-m3'), model: 'bge-m3', kind: 'embed', purposes: [], installed: true, isDefault: true }),
    ],
    ...overrides,
  });
}

// Ollama에 연결할 수 없을 때의 /api/models 응답: 모든 installed가 null이다
export function makeModelsOllamaDown(models: ModelListResponse = makeModels()): ModelListResponse {
  return {
    ...models,
    ollama: { status: 'down' },
    items: models.items.map((item) => ({ ...item, installed: null })),
  };
}

export interface AppApiOptions extends CharacterApiOptions {
  readonly personas?: readonly Persona[];
  readonly sessions?: readonly Session[];
  // 대화 ID별 활성 경로 메시지 (루트부터 시간 순)
  readonly messages?: Readonly<Record<string, readonly SessionMessage[]>>;
  readonly models?: ModelListResponse;
  // 캐릭터 이외(페르소나, 대화, 모델) 요청을 가로채 직접 응답한다. undefined를 돌려주면 기본 동작이 처리한다.
  readonly interceptApi?: (request: CharacterApiRequest) => Response | Promise<Response> | undefined;
}

const PREVIEW_CODE_POINTS = SESSION_MESSAGE_PREVIEW_LENGTH;

// 앱 전체 대역 서버: /api/characters(stubCharacterApi), /api/personas(stubPersonaApi)에 더해
// /api/sessions(목록, 생성, 상세, 수정, 삭제, 메시지)와 /api/models를 메모리에서 서버 규칙대로 처리한다.
// 호출 기록(requests/calls/mutations)은 모든 경로를 합친 것이다.
export function stubAppApi(initialCharacters: readonly Character[] = [], options: AppApiOptions = {}) {
  const characterApi = stubCharacterApi(initialCharacters, options.intercept === undefined ? {} : { intercept: options.intercept, ...(options.estimate === undefined ? {} : { estimate: options.estimate }) });
  const personaApi = stubPersonaApi(options.personas ?? [], {
    intercept: (request) => options.interceptApi?.({ ...request, signal: undefined }),
  });
  const sessions: Session[] = [...(options.sessions ?? [])];
  const messages = new Map<string, SessionMessage[]>(Object.entries(options.messages ?? {}).map(([id, items]) => [id.toLowerCase(), [...items]]));
  let models: ModelListResponse = options.models ?? makeModels();
  const requests: CharacterApiRequest[] = [];
  let clock = 0;
  const tick = (): string => {
    clock += 1;
    return new Date(Date.UTC(2026, 10, 29, 12, 0, clock)).toISOString();
  };
  const notFound = (message: string): Response => apiErrorResponse(404, 'NOT_FOUND', message);

  const summaryOf = (session: Session): SessionSummary => {
    const last = messages.get(session.id.toLowerCase())?.at(-1);
    return {
      id: session.id,
      title: session.title,
      character: session.character,
      characterVersion: session.characterVersion,
      persona: session.persona,
      modelProfileId: session.modelProfileId,
      lastMessagePreview: last === undefined ? null : Array.from(last.content).slice(0, PREVIEW_CODE_POINTS).join(''),
      lastActiveAt: session.lastActiveAt,
      createdAt: session.createdAt,
    };
  };

  const create = (body: unknown): Response => {
    const parsed = CreateSessionRequestSchema.safeParse(body);
    if (!parsed.success) {
      return validationFailed(parsed.error);
    }
    const request = parsed.data;
    const character = characterApi.state.find((item) => item.id.toLowerCase() === request.characterId.toLowerCase());
    if (character === undefined) {
      return notFound('Character not found');
    }
    const version = character.currentVersion;
    if (version.versionNo !== request.characterVersionNo) {
      return apiErrorResponse(409, 'CONFLICT', 'Character version is out of date');
    }
    const greetings = [version.greeting, ...version.alternateGreetings];
    const greeting = greetings[request.greetingIndex];
    if (greeting === undefined) {
      return apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [
        { path: 'greetingIndex', message: '선택한 첫 인사가 이 캐릭터 버전에 없습니다.' },
      ]);
    }
    const persona = request.personaId === null ? undefined : personaApi.state.find((item) => item.id === request.personaId);
    if (request.personaId !== null && persona === undefined) {
      return notFound('Persona not found');
    }
    const modelProfileId = request.modelProfileId ?? models.defaultChatProfileId;
    if (!models.items.some((item) => item.profileId === modelProfileId && item.kind === 'chat' && item.purposes.includes('chat'))) {
      return apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [
        { path: 'modelProfileId', message: '대화에 사용할 수 없는 모델입니다.' },
      ]);
    }
    const now = tick();
    const created = SessionSchema.parse({
      id: globalThis.crypto.randomUUID(),
      title: '',
      character: { id: character.id, name: character.name },
      characterVersion: { id: version.id, versionNo: version.versionNo, lang: version.lang },
      persona: persona === undefined ? null : { id: persona.id, name: persona.name },
      modelProfileId,
      greetingIndex: request.greetingIndex,
      lastActiveAt: now,
      createdAt: now,
    });
    sessions.push(created);
    if (greeting.trim() !== '') {
      messages.set(created.id.toLowerCase(), [makeSessionMessage({ content: greeting, createdAt: now })]);
    }
    return jsonResponse(created, 201);
  };

  const handleSessions = (request: CharacterApiRequest): Response => {
    const { method, body } = request;
    const url = new URL(request.path, 'http://localhost');
    // ['', 'api', 'sessions', id?, 'messages'?]
    const segments = url.pathname.split('/');
    const id = segments[3]?.toLowerCase();
    const sub = segments[4];

    if (url.pathname === '/api/models') {
      return method === 'GET' ? jsonResponse(models) : apiErrorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }
    if (id === undefined) {
      if (method === 'GET') {
        const characterId = url.searchParams.get('characterId')?.toLowerCase();
        const limit = Number(url.searchParams.get('limit') ?? '200');
        const items = sessions
          .filter((session) => characterId === undefined || session.character.id.toLowerCase() === characterId)
          .sort((a, b) => (a.lastActiveAt === b.lastActiveAt ? a.id.localeCompare(b.id) : b.lastActiveAt.localeCompare(a.lastActiveAt)))
          .slice(0, limit)
          .map(summaryOf);
        return jsonResponse({ items });
      }
      return method === 'POST' ? create(body) : apiErrorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
    }
    const index = sessions.findIndex((session) => session.id.toLowerCase() === id);
    const current = sessions[index];
    if (current === undefined) {
      return notFound('Session not found');
    }
    if (sub === 'messages' && method === 'GET') {
      // 서버 규칙(I6a): 활성 경로의 한 페이지 (기본 50개). before가 있으면 그 메시지보다 오래된 페이지.
      // nextBefore = 페이지 첫 항목의 ID (더 오래된 메시지가 없으면 null)
      const all = messages.get(id) ?? [];
      const before = url.searchParams.get('before');
      const limit = Number(url.searchParams.get('limit') ?? '50');
      const end = before === null ? all.length : all.findIndex((message) => message.id.toLowerCase() === before.toLowerCase());
      if (end < 0) {
        return notFound('Message not found');
      }
      const start = Math.max(0, end - limit);
      const items = all.slice(start, end);
      return jsonResponse({ items, nextBefore: start > 0 ? (items[0]?.id ?? null) : null });
    }
    if (sub === undefined && method === 'GET') {
      return jsonResponse(current);
    }
    if (sub === undefined && method === 'PATCH') {
      const parsed = UpdateSessionRequestSchema.safeParse(body);
      if (!parsed.success) {
        return validationFailed(parsed.error);
      }
      const { modelProfileId } = parsed.data;
      if (
        modelProfileId !== undefined &&
        !models.items.some((item) => item.profileId === modelProfileId && item.kind === 'chat' && item.purposes.includes('chat'))
      ) {
        return apiErrorResponse(400, 'VALIDATION_FAILED', 'Request validation failed', [
          { path: 'modelProfileId', message: '대화에 사용할 수 없는 모델입니다.' },
        ]);
      }
      const updated: Session = {
        ...current,
        ...(parsed.data.title === undefined ? {} : { title: parsed.data.title }),
        ...(modelProfileId === undefined ? {} : { modelProfileId }),
      };
      sessions[index] = updated;
      return jsonResponse(updated);
    }
    if (sub === undefined && method === 'DELETE') {
      sessions.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    return apiErrorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
  };

  const fetchMock = vi.fn<typeof fetch>((input, init): Promise<Response> => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const rawBody: unknown = init?.body;
    const request: CharacterApiRequest = {
      method: init?.method ?? 'GET',
      path,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof rawBody === 'string' ? JSON.parse(rawBody) : undefined,
      signal: init?.signal ?? undefined,
    };
    requests.push(request);
    const pathname = new URL(path, 'http://localhost').pathname;
    if (pathname === '/api/characters' || pathname.startsWith('/api/characters/')) {
      return characterApi.fetchMock(input, init);
    }
    if (pathname === '/api/personas' || pathname.startsWith('/api/personas/')) {
      return personaApi.fetchMock(input, init);
    }
    if (pathname === '/api/sessions' || pathname.startsWith('/api/sessions/') || pathname === '/api/models') {
      return Promise.resolve(options.interceptApi?.(request) ?? handleSessions(request));
    }
    return Promise.resolve(options.interceptApi?.(request) ?? apiErrorResponse(404, 'NOT_FOUND', 'Not found'));
  });
  vi.stubGlobal('fetch', fetchMock);

  return {
    ...characterApi,
    fetchMock,
    requests,
    // 호출 순서대로 "METHOD /path?query" (모든 경로)
    calls: (): readonly string[] => requests.map((request) => `${request.method} ${request.path}`),
    // 저장 요청(GET 이외)만. 토큰 추정은 아무것도 저장하지 않으므로 뺀다.
    mutations: (): readonly CharacterApiRequest[] =>
      requests.filter((request) => request.method !== 'GET' && request.path !== '/api/characters/token-estimate'),
    characters: characterApi,
    personas: personaApi,
    sessions,
    messages,
    setModels: (next: ModelListResponse): void => {
      models = next;
    },
    // 서버 쪽에서 대화를 삭제한 것처럼 처리한다 (이후 모든 요청은 404)
    deleteSessionElsewhere: (id: string): void => {
      const index = sessions.findIndex((session) => session.id.toLowerCase() === id.toLowerCase());
      if (index >= 0) {
        sessions.splice(index, 1);
      }
    },
  };
}
