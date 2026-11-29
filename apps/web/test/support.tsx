import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import type { ApiError, HealthResponse, Persona } from '@lcc/shared';
import { ModelProfileIdSchema, PersonaIdSchema, UpdatePersonaRequestSchema, CreatePersonaRequestSchema } from '@lcc/shared';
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
export async function renderAppAt(path: string): Promise<RenderResult & { readonly queryClient: QueryClient; readonly router: ReturnType<typeof createAppRouter> }> {
  // jsdom은 window.scrollTo를 구현하지 않아 라우터의 스크롤 복원이 경고를 쏟아낸다. 빈 함수로 대체한다 (setup이 매 테스트 뒤 복원).
  vi.stubGlobal('scrollTo', vi.fn());
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const history = createMemoryHistory({ initialEntries: [path] });
  const router = createAppRouter({ queryClient, history });
  await router.load();
  const result = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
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
