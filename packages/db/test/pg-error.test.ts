import { describe, expect, it } from 'vitest';

import { PG_CHECK_VIOLATION, PG_FOREIGN_KEY_VIOLATION, PG_UNIQUE_VIOLATION, pgErrorCode, pgErrorConstraint } from '../src/index.js';

// Postgres 오류 판별 헬퍼: 오류 자체 또는 cause(DrizzleQueryError)에서 SQLSTATE와 제약 이름을 읽는다

describe('SQLSTATE 상수', () => {
  it('유니크, 외래 키, CHECK 위반 코드다', () => {
    expect(PG_UNIQUE_VIOLATION).toBe('23505');
    expect(PG_FOREIGN_KEY_VIOLATION).toBe('23503');
    expect(PG_CHECK_VIOLATION).toBe('23514');
  });
});

describe('pgErrorCode / pgErrorConstraint', () => {
  it('오류 자체의 code와 constraint를 읽는다', () => {
    const error = Object.assign(new Error('x'), { code: '23505', constraint: 'example_uq' });

    expect(pgErrorCode(error)).toBe('23505');
    expect(pgErrorConstraint(error)).toBe('example_uq');
  });

  it('감싼 오류(cause)에서도 읽는다', () => {
    const cause = Object.assign(new Error('inner'), { code: '23514', constraint: 'example_check' });
    const wrapped = new Error('Failed query', { cause });

    expect(pgErrorCode(wrapped)).toBe('23514');
    expect(pgErrorConstraint(wrapped)).toBe('example_check');
  });

  it('바깥 오류의 값이 cause보다 우선한다', () => {
    const wrapped = Object.assign(new Error('outer', { cause: { code: '23514' } }), { code: '23505' });

    expect(pgErrorCode(wrapped)).toBe('23505');
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['문자열', 'boom'],
    ['숫자', 42],
    ['code 없는 Error', new Error('plain')],
    ['code가 문자열이 아님', { code: 23505 }],
    ['cause가 null', { cause: null }],
    ['cause가 객체가 아님', { cause: 'x' }],
    ['cause의 code가 문자열이 아님', { cause: { code: 1 } }],
  ])('%s이면 undefined다', (_label, value) => {
    expect(pgErrorCode(value)).toBeUndefined();
    expect(pgErrorConstraint(value)).toBeUndefined();
  });
});
