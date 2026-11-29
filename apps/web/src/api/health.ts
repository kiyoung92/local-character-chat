import { HealthResponseSchema } from '@lcc/shared';
import type { HealthResponse } from '@lcc/shared';
import { useQuery } from '@tanstack/react-query';

import { fetchJson } from './client';

export const HEALTH_PATH = '/api/health';
export const HEALTH_REFETCH_INTERVAL_MS = 10_000;
export const healthQueryKey = ['health'] as const;

// 200(ok|degraded)과 503(down) 모두 HealthResponse 본문이다
export function fetchHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return fetchJson(HEALTH_PATH, HealthResponseSchema, {
    acceptStatuses: [503],
    ...(signal === undefined ? {} : { signal }),
  });
}

export function useHealthQuery() {
  return useQuery({
    queryKey: healthQueryKey,
    queryFn: ({ signal }) => fetchHealth(signal),
    refetchInterval: HEALTH_REFETCH_INTERVAL_MS,
    retry: false,
  });
}
