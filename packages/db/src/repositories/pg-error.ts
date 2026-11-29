// Postgres 오류(SQLSTATE) 판별 헬퍼.
// drizzle-orm은 드라이버 오류를 DrizzleQueryError로 감싸 cause에 넣으므로 오류 자체와 cause를 모두 확인한다.

export const PG_UNIQUE_VIOLATION = '23505';
export const PG_FOREIGN_KEY_VIOLATION = '23503';
export const PG_CHECK_VIOLATION = '23514';

function readStringProperty(value: unknown, key: 'code' | 'constraint'): string | undefined {
  if (typeof value !== 'object' || value === null || !(key in value)) {
    return undefined;
  }
  const property: unknown = Reflect.get(value, key);
  return typeof property === 'string' ? property : undefined;
}

function causeOf(error: unknown): unknown {
  if (typeof error !== 'object' || error === null || !('cause' in error)) {
    return undefined;
  }
  return error.cause;
}

// SQLSTATE 코드 (없으면 undefined)
export function pgErrorCode(error: unknown): string | undefined {
  return readStringProperty(error, 'code') ?? readStringProperty(causeOf(error), 'code');
}

// 위반된 제약/인덱스 이름 (없으면 undefined)
export function pgErrorConstraint(error: unknown): string | undefined {
  return readStringProperty(error, 'constraint') ?? readStringProperty(causeOf(error), 'constraint');
}
