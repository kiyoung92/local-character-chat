import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { check, timestamp, vector } from 'drizzle-orm/pg-core';
import type { AnyPgColumn, CheckBuilder } from 'drizzle-orm/pg-core';

// 스키마 공통 헬퍼. 컬럼 빌더는 테이블마다 새로 만들어야 하므로 함수로 제공한다.

// 임베딩 차원 (bge-m3). 모델 교체 시 embed_model 컬럼 + blue/green 재색인으로 처리한다.
export const EMBEDDING_DIMENSIONS = 1024;

export function createdAt() {
  return timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();
}

export function updatedAt() {
  return timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow();
}

// 값이 없을 수 있는 시각 컬럼 (deleted_at, published_at 등)
export function nullableTimestamp(name: string) {
  return timestamp(name, { withTimezone: true, mode: 'date' });
}

export function vector1024(name: string) {
  return vector(name, { dimensions: EMBEDDING_DIMENSIONS });
}

// sql.raw로 들어가는 리터럴은 이 패턴만 허용한다 (SQL 주입 방지)
const SAFE_ENUM_LITERAL = /^[a-z0-9_]+$/;

// 공유 `as const` 배열로 `CHECK (col IN (...))` 제약을 만든다 (pgEnum 대신 text + CHECK)
export function enumCheck(name: string, column: AnyPgColumn, values: readonly string[]): CheckBuilder {
  if (values.length === 0) {
    throw new Error(`enumCheck ${name}: values must not be empty`);
  }
  for (const value of values) {
    if (!SAFE_ENUM_LITERAL.test(value)) {
      throw new Error(`enumCheck ${name}: unsafe literal ${JSON.stringify(value)}`);
    }
  }
  const list = values.map((value) => `'${value}'`).join(', ');
  return check(name, sql`${column} IN (${sql.raw(list)})`);
}

// 소문자 64자리 hex(sha256) 형식 CHECK
export function sha256Check(name: string, column: AnyPgColumn): CheckBuilder {
  return check(name, sql`${column} ~ ${sql.raw(`'^[0-9a-f]{64}$'`)}`);
}

// 빈 배열 기본값 (jsonb / text[] / uuid[])
export const EMPTY_JSONB_ARRAY: SQL = sql`'[]'::jsonb`;
export const EMPTY_TEXT_ARRAY: SQL = sql`'{}'::text[]`;
export const EMPTY_UUID_ARRAY: SQL = sql`'{}'::uuid[]`;
