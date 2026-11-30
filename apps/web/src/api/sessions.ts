import { SessionListResponseSchema, SessionMessageListResponseSchema, SessionSchema } from '@lcc/shared';
import type {
  CharacterId,
  CreateSessionRequest,
  MessageId,
  Session,
  SessionId,
  SessionListResponse,
  SessionMessageListResponse,
  UpdateSessionRequest,
} from '@lcc/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';

import { charactersQueryKey, retryUnlessNotFound } from './characters';
import { fetchJson, sendJson, sendNoContent } from './client';
import { personasQueryKey } from './personas';

export const SESSIONS_PATH = '/api/sessions';

// 키 구조: ['sessions'] 아래에 목록 ['sessions', 'list', 조건]과 상세 ['sessions', 'detail', id],
// 메시지 ['sessions', 'detail', id, 'messages']가 있다. ['sessions', 'list']로 무효화하면 모든 목록을 다시 불러온다.
export const sessionsQueryKey = ['sessions'] as const;
export const sessionListsQueryKey = ['sessions', 'list'] as const;

export interface SessionListParams {
  readonly characterId?: CharacterId;
  readonly limit?: number;
}

export function sessionListQueryKey(params: SessionListParams) {
  return [
    'sessions',
    'list',
    {
      ...(params.characterId === undefined ? {} : { characterId: params.characterId }),
      ...(params.limit === undefined ? {} : { limit: params.limit }),
    },
  ] as const;
}

export function sessionQueryKey(id: SessionId) {
  return ['sessions', 'detail', id] as const;
}

export function sessionMessagesQueryKey(id: SessionId) {
  return ['sessions', 'detail', id, 'messages'] as const;
}

function sessionPath(id: SessionId): string {
  return `${SESSIONS_PATH}/${encodeURIComponent(id)}`;
}

function signalOption(signal: AbortSignal | undefined): { readonly signal?: AbortSignal } {
  return signal === undefined ? {} : { signal };
}

// 조건이 있을 때만 쿼리 문자열을 붙인다 (limit 생략 = 서버 기본값)
export function sessionListPath(params: SessionListParams): string {
  const search = new URLSearchParams();
  if (params.characterId !== undefined) {
    search.set('characterId', params.characterId);
  }
  if (params.limit !== undefined) {
    search.set('limit', String(params.limit));
  }
  const query = search.toString();
  return query === '' ? SESSIONS_PATH : `${SESSIONS_PATH}?${query}`;
}

export function fetchSessions(params: SessionListParams, signal?: AbortSignal): Promise<SessionListResponse> {
  return fetchJson(sessionListPath(params), SessionListResponseSchema, signalOption(signal));
}

export function fetchSession(id: SessionId, signal?: AbortSignal): Promise<Session> {
  return fetchJson(sessionPath(id), SessionSchema, signalOption(signal));
}

export interface SessionMessagesPageParams {
  // 이 메시지보다 오래된 페이지 (생략 = 최신 페이지)
  readonly before?: MessageId;
  // 페이지 크기 (생략 = 서버 기본값 50)
  readonly limit?: number;
}

export function sessionMessagesPagePath(id: SessionId, params: SessionMessagesPageParams = {}): string {
  const search = new URLSearchParams();
  if (params.before !== undefined) {
    search.set('before', params.before);
  }
  if (params.limit !== undefined) {
    search.set('limit', String(params.limit));
  }
  const query = search.toString();
  const base = `${sessionPath(id)}/messages`;
  return query === '' ? base : `${base}?${query}`;
}

export function fetchSessionMessages(
  id: SessionId,
  params: SessionMessagesPageParams = {},
  signal?: AbortSignal,
): Promise<SessionMessageListResponse> {
  return fetchJson(sessionMessagesPagePath(id, params), SessionMessageListResponseSchema, signalOption(signal));
}

export function useSessionsQuery(params: SessionListParams) {
  return useQuery({
    queryKey: sessionListQueryKey(params),
    queryFn: ({ signal }) => fetchSessions(params, signal),
  });
}

// 404(삭제되었거나 없는 대화)는 다시 시도해도 같으므로 재시도하지 않는다
export function useSessionQuery(id: SessionId) {
  return useQuery({
    queryKey: sessionQueryKey(id),
    queryFn: ({ signal }) => fetchSession(id, signal),
    retry: retryUnlessNotFound,
  });
}

// 페이지 매개변수: undefined = 최신 페이지, 그 외 = 그 메시지보다 오래된 페이지
type MessagesPageParam = MessageId | undefined;
export type SessionMessagePages = InfiniteData<SessionMessageListResponse, MessagesPageParam>;

// 활성 경로 메시지 (DQ3-A). pages[0]이 최신 페이지이고 뒤로 갈수록 오래된 페이지다.
// "이전 메시지 더 보기"는 fetchNextPage로 nextBefore 이전 페이지를 더한다 (nextBefore가 null이면 더 없음).
// 다시 불러오기(refetch)는 최신 페이지부터 차례로 같은 수의 페이지를 새 nextBefore로 다시 읽는다.
export function useSessionMessagesQuery(id: SessionId) {
  return useInfiniteQuery<
    SessionMessageListResponse,
    Error,
    SessionMessagePages,
    ReturnType<typeof sessionMessagesQueryKey>,
    MessagesPageParam
  >({
    queryKey: sessionMessagesQueryKey(id),
    queryFn: ({ signal, pageParam }) => fetchSessionMessages(id, pageParam === undefined ? {} : { before: pageParam }, signal),
    initialPageParam: undefined,
    getNextPageParam: (lastPage) => lastPage.nextBefore ?? undefined,
    retry: retryUnlessNotFound,
  });
}

// 대화 수(캐릭터 sessionCount, 페르소나 sessionCount)와 대화 목록을 다시 불러온다
function invalidateAfterSessionChange(queryClient: QueryClient): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: sessionListsQueryKey }),
    queryClient.invalidateQueries({ queryKey: charactersQueryKey }),
    queryClient.invalidateQueries({ queryKey: personasQueryKey }),
  ]);
}

// 생성: 성공하면 응답으로 상세 캐시를 채운다 (대화 화면이 다시 요청하지 않는다).
// 성공/실패와 관계없이 목록·캐릭터·페르소나를 다시 불러온다. 409/404 뒤에는 이 무효화가
// 대화상자가 보고 있는 캐릭터(최신 버전 또는 404)와 페르소나 목록을 새로 가져온다.
export function useCreateSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: CreateSessionRequest): Promise<Session> =>
      sendJson(SESSIONS_PATH, SessionSchema, { method: 'POST', body: request }),
    onSuccess: (session) => {
      queryClient.setQueryData(sessionQueryKey(session.id), session);
    },
    onSettled: () => invalidateAfterSessionChange(queryClient),
  });
}

export interface UpdateSessionVariables {
  readonly id: SessionId;
  readonly request: UpdateSessionRequest;
}

// 모든 대화 변경(제목/모델)이 같은 scope를 써서 한 번에 하나씩 차례로 실행된다.
// 앞선 변경이 끝날 때까지(onSettled의 목록 다시 불러오기 포함) 다음 변경은 대기(pending) 상태로 기다린다.
const sessionUpdateScope = { id: 'session-update' } as const;

// 제목/모델 변경: 성공하면 응답으로 상세 캐시를 바꾸고(추가 GET 없음), 목록(제목 표시)을 다시 불러온다.
// 변경이 차례로 실행되므로 마지막으로 적용되는 응답이 곧 서버의 최종 상태다
// (예: 제목 저장 중에 모델을 바꾸면 모델 PATCH는 제목 PATCH가 끝난 뒤 보내지고, 그 응답에는 새 제목도 들어 있다).
// 대화마다가 아니라 하나의 scope를 쓰는 이유: 대상 id가 mutate 인자로 들어와 hook 옵션에서 정할 수 없고,
// 다른 대화의 변경까지 기다리는 비용은 작다.
export function useUpdateSession() {
  const queryClient = useQueryClient();
  return useMutation({
    scope: sessionUpdateScope,
    mutationFn: ({ id, request }: UpdateSessionVariables): Promise<Session> =>
      sendJson(sessionPath(id), SessionSchema, { method: 'PATCH', body: request }),
    onSuccess: (session) => {
      queryClient.setQueryData(sessionQueryKey(session.id), session);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: sessionListsQueryKey }),
  });
}

// 삭제(204)와 이미 삭제됨(404) 모두 목록과 대화 수를 다시 불러온다 (onSettled는 둘 다에서 실행된다).
// 상세 캐시는 대화 화면을 떠난 뒤 removeSessionDetail로 지운다 (removeCharacterDetail과 같은 이유).
export function useDeleteSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: SessionId): Promise<void> => sendNoContent(sessionPath(id), { method: 'DELETE' }),
    onSettled: () => invalidateAfterSessionChange(queryClient),
  });
}

// 상세와 그 아래 메시지 캐시를 함께 지운다
export function removeSessionDetail(queryClient: QueryClient, id: SessionId): void {
  queryClient.removeQueries({ queryKey: sessionQueryKey(id) });
}
