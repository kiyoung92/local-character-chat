import { PersonaListResponseSchema, PersonaSchema } from '@lcc/shared';
import type { CreatePersonaRequest, Persona, PersonaId, PersonaListResponse, UpdatePersonaRequest } from '@lcc/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { fetchJson, sendJson, sendNoContent } from './client';

export const PERSONAS_PATH = '/api/personas';
export const personasQueryKey = ['personas'] as const;

function personaPath(id: PersonaId): string {
  return `${PERSONAS_PATH}/${encodeURIComponent(id)}`;
}

export function fetchPersonas(signal?: AbortSignal): Promise<PersonaListResponse> {
  return fetchJson(PERSONAS_PATH, PersonaListResponseSchema, signal === undefined ? {} : { signal });
}

export interface PersonasQueryOptions {
  // 생략하면 QueryClient 기본 재시도를 따른다
  readonly retry?: boolean;
}

export function usePersonasQuery(options: PersonasQueryOptions = {}) {
  return useQuery({
    queryKey: personasQueryKey,
    queryFn: ({ signal }) => fetchPersonas(signal),
    ...(options.retry === undefined ? {} : { retry: options.retry }),
  });
}

export interface UpdatePersonaVariables {
  readonly id: PersonaId;
  readonly request: UpdatePersonaRequest;
}

// 모든 변경은 성공/실패와 관계없이 목록을 다시 불러온다 (404로 이미 삭제된 항목도 목록에서 사라진다)
export function useCreatePersona() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (request: CreatePersonaRequest): Promise<Persona> =>
      sendJson(PERSONAS_PATH, PersonaSchema, { method: 'POST', body: request }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: personasQueryKey }),
  });
}

// 이름/설명 수정과 기본 지정/해제(isDefault)를 모두 처리한다
export function useUpdatePersona() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, request }: UpdatePersonaVariables): Promise<Persona> =>
      sendJson(personaPath(id), PersonaSchema, { method: 'PATCH', body: request }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: personasQueryKey }),
  });
}

// DELETE는 본문 없이 보낸다 (Content-Type 없음 → 204)
export function useDeletePersona() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: PersonaId): Promise<void> => sendNoContent(personaPath(id), { method: 'DELETE' }),
    onSuccess: (_data, id) => {
      // 다시 불러오기 전에 목록에서 바로 빼서 포커스 이동 대상(빈 상태의 추가 버튼 등)이 즉시 그려지게 한다
      queryClient.setQueryData<PersonaListResponse>(personasQueryKey, (previous) =>
        previous === undefined ? previous : { items: previous.items.filter((item) => item.id !== id) },
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: personasQueryKey }),
  });
}
