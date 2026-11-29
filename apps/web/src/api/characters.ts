import { CharacterListResponseSchema, CharacterSchema, CharacterTokenEstimateSchema } from '@lcc/shared';
import type {
  Character,
  CharacterId,
  CharacterListResponse,
  CharacterTokenEstimate,
  CharacterTokenEstimateRequest,
  CreateCharacterRequest,
  PublishCharacterVersionRequest,
  UpdateCharacterRequest,
} from '@lcc/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';

import { ApiClientError, fetchJson, sendJson, sendNoContent } from './client';

export const CHARACTERS_PATH = '/api/characters';
export const TOKEN_ESTIMATE_PATH = `${CHARACTERS_PATH}/token-estimate`;

// 목록은 ['characters'], 상세는 ['characters', id]. ['characters']로 무효화하면 둘 다 다시 불러온다.
export const charactersQueryKey = ['characters'] as const;

export function characterQueryKey(id: CharacterId) {
  return ['characters', id] as const;
}

function characterPath(id: CharacterId): string {
  return `${CHARACTERS_PATH}/${encodeURIComponent(id)}`;
}

function signalOption(signal: AbortSignal | undefined): { readonly signal?: AbortSignal } {
  return signal === undefined ? {} : { signal };
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 404;
}

export function isConflictError(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 409;
}

export function fetchCharacters(signal?: AbortSignal): Promise<CharacterListResponse> {
  return fetchJson(CHARACTERS_PATH, CharacterListResponseSchema, signalOption(signal));
}

export function fetchCharacter(id: CharacterId, signal?: AbortSignal): Promise<Character> {
  return fetchJson(characterPath(id), CharacterSchema, signalOption(signal));
}

// 404(삭제되었거나 없는 캐릭터)는 다시 시도해도 같으므로 재시도하지 않는다
const MAX_RETRIES = 3;
export function retryUnlessNotFound(failureCount: number, error: unknown): boolean {
  return !isNotFoundError(error) && failureCount < MAX_RETRIES;
}

export function characterQueryOptions(id: CharacterId) {
  return queryOptions({
    queryKey: characterQueryKey(id),
    queryFn: ({ signal }) => fetchCharacter(id, signal),
    retry: retryUnlessNotFound,
  });
}

export function useCharactersQuery() {
  return useQuery({
    queryKey: charactersQueryKey,
    queryFn: ({ signal }) => fetchCharacters(signal),
  });
}

export function useCharacterQuery(id: CharacterId) {
  return useQuery(characterQueryOptions(id));
}

export interface PublishCharacterVersionVariables {
  readonly id: CharacterId;
  readonly request: PublishCharacterVersionRequest;
}

export interface RenameCharacterVariables {
  readonly id: CharacterId;
  readonly request: UpdateCharacterRequest;
}

// 생성/발행/이름 변경은 성공하면 응답으로 상세 캐시를 바로 채우고, 성공/실패와 관계없이 ['characters']를 다시 불러온다
export function useCreateCharacter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: CreateCharacterRequest): Promise<Character> =>
      sendJson(CHARACTERS_PATH, CharacterSchema, { method: 'POST', body: request }),
    onSuccess: (character) => {
      queryClient.setQueryData(characterQueryKey(character.id), character);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: charactersQueryKey }),
  });
}

export function usePublishCharacterVersion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, request }: PublishCharacterVersionVariables): Promise<Character> =>
      sendJson(`${characterPath(id)}/versions`, CharacterSchema, { method: 'POST', body: request }),
    onSuccess: (character) => {
      queryClient.setQueryData(characterQueryKey(character.id), character);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: charactersQueryKey }),
  });
}

export function useRenameCharacter() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, request }: RenameCharacterVariables): Promise<Character> =>
      sendJson(characterPath(id), CharacterSchema, { method: 'PATCH', body: request }),
    onSuccess: (character) => {
      queryClient.setQueryData(characterQueryKey(character.id), character);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: charactersQueryKey }),
  });
}

// 삭제(204) 또는 이미 삭제됨(404): 목록 캐시에서 바로 빼고, 목록 키만 정확히 무효화한다 (상세는 다시 불러오지 않는다).
// 상세 캐시는 상세 화면을 떠난 뒤 removeCharacterDetail로 지운다. 화면이 남아 있는 동안 지우면
// 다시 그릴 때 관찰자가 새 쿼리를 만들어 삭제된 캐릭터를 다시 요청(404)하기 때문이다.
export function useDeleteCharacter() {
  const queryClient = useQueryClient();
  const removeFromList = (id: CharacterId) => {
    queryClient.setQueryData<CharacterListResponse>(charactersQueryKey, (previous) =>
      previous === undefined ? previous : { items: previous.items.filter((item) => item.id !== id) },
    );
  };
  return useMutation({
    mutationFn: (id: CharacterId): Promise<void> => sendNoContent(characterPath(id), { method: 'DELETE' }),
    onSuccess: (_data, id) => {
      removeFromList(id);
    },
    onError: (error, id) => {
      if (isNotFoundError(error)) {
        removeFromList(id);
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: charactersQueryKey, exact: true }),
  });
}

export function removeCharacterDetail(queryClient: QueryClient, id: CharacterId): void {
  queryClient.removeQueries({ queryKey: characterQueryKey(id), exact: true });
}

// 토큰 추정은 입력이 바뀔 때마다 새로 계산하므로 쿼리 캐시에 넣지 않는다 (이전 요청은 signal로 취소)
export function fetchTokenEstimate(
  request: CharacterTokenEstimateRequest,
  signal: AbortSignal,
): Promise<CharacterTokenEstimate> {
  return sendJson(TOKEN_ESTIMATE_PATH, CharacterTokenEstimateSchema, { method: 'POST', body: request, signal });
}
