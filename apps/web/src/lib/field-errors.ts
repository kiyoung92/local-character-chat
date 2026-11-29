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
