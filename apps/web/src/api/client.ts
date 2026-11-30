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

type JsonReadResult = { readonly ok: true; readonly body: unknown } | { readonly ok: false };

async function readJson(response: Response): Promise<JsonReadResult> {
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

  return parseJsonResponse(path, response, schema, acceptStatuses);
}

// 응답 본문(JSON)을 읽어 ApiError로 바꾼 http 오류를 만든다
function httpError(path: string, response: Response, json: JsonReadResult): ApiClientError {
  const apiError = json.ok ? ApiErrorSchema.safeParse(json.body) : undefined;
  return new ApiClientError({
    kind: 'http',
    message: `Request to ${path} returned HTTP ${String(response.status)}`,
    status: response.status,
    ...(apiError?.success === true ? { apiError: apiError.data } : {}),
  });
}

async function parseJsonResponse<Schema extends z.ZodType>(
  path: string,
  response: Response,
  schema: Schema,
  acceptStatuses: readonly number[],
): Promise<z.output<Schema>> {
  const json = await readJson(response);

  if (!response.ok && !acceptStatuses.includes(response.status)) {
    throw httpError(path, response, json);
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

// 변경 요청(POST/PATCH/PUT/DELETE). 본문이 있을 때만 Content-Type을 보낸다
// (서버는 Content-Type: application/json + 빈 본문을 400으로 거부한다).
export type MutationMethod = 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface SendOptions {
  readonly method: MutationMethod;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  // 추가 요청 헤더 (예: Idempotency-Key). Accept/Content-Type은 클라이언트가 정한다
  readonly headers?: Readonly<Record<string, string>>;
}

async function sendRequest(path: string, options: SendOptions): Promise<Response> {
  const { method, body, signal, headers } = options;
  try {
    return await fetch(path, {
      method,
      headers: {
        ...headers,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: signal ?? null,
    });
  } catch (cause) {
    throw new ApiClientError({ kind: 'network', message: `Request to ${path} failed`, cause });
  }
}

// JSON 본문을 돌려주는 변경 요청. 응답은 schema로 검증한다.
export async function sendJson<Schema extends z.ZodType>(
  path: string,
  schema: Schema,
  options: SendOptions,
): Promise<z.output<Schema>> {
  const response = await sendRequest(path, options);
  return parseJsonResponse(path, response, schema, []);
}

// 204 No Content를 기대하는 변경 요청. 성공 시 본문을 읽지 않는다.
export async function sendNoContent(path: string, options: SendOptions): Promise<void> {
  const response = await sendRequest(path, options);
  if (!response.ok) {
    throw httpError(path, response, await readJson(response));
  }
  if (response.status !== 204) {
    throw new ApiClientError({
      kind: 'schema',
      message: `Response from ${path} returned HTTP ${String(response.status)} instead of 204`,
      status: response.status,
    });
  }
}

// SSE(text/event-stream) GET. 2xx면 응답 본문 스트림을 돌려주고, 아니면 JSON 에러 본문을 읽어 http 오류를 던진다.
// 본문을 읽을 수 없는 2xx 응답은 schema 오류다.
export async function openEventStream(path: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  let response: Response;
  try {
    response = await fetch(path, { headers: { Accept: 'text/event-stream' }, signal });
  } catch (cause) {
    throw new ApiClientError({ kind: 'network', message: `Request to ${path} failed`, cause });
  }
  if (!response.ok) {
    throw httpError(path, response, await readJson(response));
  }
  if (response.body === null) {
    throw new ApiClientError({ kind: 'schema', message: `Response from ${path} has no body`, status: response.status });
  }
  return response.body;
}
