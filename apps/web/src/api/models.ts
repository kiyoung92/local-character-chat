import { ModelListResponseSchema } from '@lcc/shared';
import type { ModelListResponse } from '@lcc/shared';
import { useQuery } from '@tanstack/react-query';

import { fetchJson } from './client';

export const MODELS_PATH = '/api/models';
export const modelsQueryKey = ['models'] as const;
// 설치 여부는 자주 바뀌지 않으므로 30초 동안은 다시 묻지 않는다
export const MODELS_STALE_TIME_MS = 30_000;

export function fetchModels(signal?: AbortSignal): Promise<ModelListResponse> {
  return fetchJson(MODELS_PATH, ModelListResponseSchema, signal === undefined ? {} : { signal });
}

// Ollama 장애도 200(status 'down')으로 오므로, 실패는 API 자체의 문제다.
// 재시도하지 않고 바로 "기본 모델" 대체 동작으로 넘어가 새 대화 만들기가 기다리지 않게 한다.
export function useModelsQuery() {
  return useQuery({
    queryKey: modelsQueryKey,
    queryFn: ({ signal }) => fetchModels(signal),
    staleTime: MODELS_STALE_TIME_MS,
    retry: false,
  });
}
