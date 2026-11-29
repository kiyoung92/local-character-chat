import { API_ERROR_CODES } from '@lcc/shared';
import type { z } from 'zod';

import { ApiClientError } from '../api/client';

// 폼 검증 오류(클라이언트 zod issue, 서버 VALIDATION_FAILED details)를 필드별 메시지로 바꾼다.
// 알려진 필드가 아닌 경로의 오류는 form(폼 전체) 메시지로 모은다.

export type FieldErrors<Field extends string> = Partial<Record<Field | 'form', string>>;

interface PathMessage {
  // '.'으로 이은 경로 (루트는 빈 문자열)
  readonly path: string;
  readonly message: string;
}

function isField<Field extends string>(fields: readonly Field[], value: string): value is Field {
  return fields.some((field) => field === value);
}

// 경로의 첫 마디가 필드 이름이면 그 필드의 오류로 본다. 필드마다 첫 메시지만 쓴다.
function collect<Field extends string>(fields: readonly Field[], entries: readonly PathMessage[]): FieldErrors<Field> {
  const result: FieldErrors<Field> = {};
  for (const { path, message } of entries) {
    const head = path.split('.')[0] ?? '';
    const key: Field | 'form' = isField(fields, head) ? head : 'form';
    result[key] ??= message;
  }
  return result;
}

export function fieldErrorsFromZod<Field extends string>(fields: readonly Field[], error: z.ZodError): FieldErrors<Field> {
  return collect(
    fields,
    error.issues.map((issue) => ({ path: issue.path.map((segment) => String(segment)).join('.'), message: issue.message })),
  );
}

// 서버 VALIDATION_FAILED의 details 중 알려진 필드 오류만 돌려준다. 해당하지 않으면 undefined.
export function fieldErrorsFromApi<Field extends string>(fields: readonly Field[], error: unknown): FieldErrors<Field> | undefined {
  if (!(error instanceof ApiClientError) || error.apiError?.error.code !== API_ERROR_CODES.VALIDATION_FAILED) {
    return undefined;
  }
  const details = (error.apiError.error.details ?? []).filter(({ path }) => isField(fields, path.split('.')[0] ?? ''));
  return details.length === 0 ? undefined : collect(fields, details);
}

// --- 전체 경로 기준 오류 (목록 항목처럼 경로 깊이가 있는 폼용) ---

// 키는 '.'으로 이은 전체 경로다 (예: 'name', 'alternateGreetings', 'alternateGreetings.2', 루트는 '').
// 경로마다 첫 메시지만 쓴다. 경로를 필드에 대응시키는 일은 호출하는 폼이 맡는다.
export type PathErrors = ReadonlyMap<string, string>;

function collectPaths(entries: readonly PathMessage[]): PathErrors {
  const result = new Map<string, string>();
  for (const { path, message } of entries) {
    if (!result.has(path)) {
      result.set(path, message);
    }
  }
  return result;
}

export function pathErrorsFromZod(error: z.ZodError): PathErrors {
  return collectPaths(
    error.issues.map((issue) => ({ path: issue.path.map((segment) => String(segment)).join('.'), message: issue.message })),
  );
}

// 서버 VALIDATION_FAILED의 details를 경로별로 돌려준다. 검증 오류가 아니거나 details가 없으면 undefined.
export function pathErrorsFromApi(error: unknown): PathErrors | undefined {
  if (!(error instanceof ApiClientError) || error.apiError?.error.code !== API_ERROR_CODES.VALIDATION_FAILED) {
    return undefined;
  }
  const details = error.apiError.error.details ?? [];
  return details.length === 0 ? undefined : collectPaths(details);
}
