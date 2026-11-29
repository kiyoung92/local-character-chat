import { ApiErrorSchema } from '@lcc/shared';
import type { ApiError } from '@lcc/shared';
import type { z } from 'zod';

// API 호출 공통 클라이언트. 모든 응답 본문은 zod 스키마로 검증한 뒤에만 사용한다.

export type ApiClientErrorKind = 'network' | 'http' | 'schema';

interface ApiClientErrorInit {
  readonly kind: ApiClientErrorKind;
  readonly message: string;
  readonly status?: number;
  readonly apiError?: ApiError;
  readonly cause?: unknown;
}

export class ApiClientError extends Error {
  override readonly name = 'ApiClientError';
  readonly kind: ApiClientErrorKind;
  // HTTP 응답을 받은 경우의 상태 코드 (network 오류에는 없다)
  readonly status: number | undefined;
  // 서버가 ApiError 형식으로 응답한 경우의 본문
  readonly apiError: ApiError | undefined;

  constructor(init: ApiClientErrorInit) {
    super(init.message, { cause: init.cause });
    this.kind = init.kind;
    this.status = init.status;
    this.apiError = init.apiError;
  }
}

export interface FetchJsonOptions {
  // 2xx 외에 정상 본문으로 받아들일 상태 코드 (예: health의 503)
  readonly acceptStatuses?: readonly number[];
  readonly signal?: AbortSignal;
}

async function readJson(response: Response): Promise<{ readonly ok: true; readonly body: unknown } | { readonly ok: false }> {
  try {
    const body: unknown = await response.json();
    return { ok: true, body };
  } catch {
    return { ok: false };
  }
}

export async function fetchJson<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  options: FetchJsonOptions = {},
): Promise<z.output<Schema>> {
  const acceptStatuses = options.acceptStatuses ?? [];

  let response: Response;
  try {
    response = await fetch(path, {
      headers: { Accept: 'application/json' },
      signal: options.signal ?? null,
    });
  } catch (cause) {
    throw new ApiClientError({ kind: 'network', message: `Request to ${path} failed`, cause });
  }

  const json = await readJson(response);

  if (!response.ok && !acceptStatuses.includes(response.status)) {
    const apiError = json.ok ? ApiErrorSchema.safeParse(json.body) : undefined;
    throw new ApiClientError({
      kind: 'http',
      message: `Request to ${path} returned HTTP ${String(response.status)}`,
      status: response.status,
      ...(apiError?.success === true ? { apiError: apiError.data } : {}),
    });
  }

  if (!json.ok) {
    throw new ApiClientError({
      kind: 'schema',
      message: `Response from ${path} is not valid JSON`,
      status: response.status,
    });
  }

  const parsed = schema.safeParse(json.body);
  if (!parsed.success) {
    throw new ApiClientError({
      kind: 'schema',
      message: `Response from ${path} does not match the expected schema`,
      status: response.status,
      cause: parsed.error,
    });
  }
  return parsed.data;
}
