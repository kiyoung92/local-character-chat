import { describe, expect, it } from 'vitest';

import { assertNever, err, ok } from '../src/index.js';
import type { Result } from '../src/index.js';

function parsePositive(value: number): Result<number, string> {
  return value > 0 ? ok(value) : err('must be positive');
}

describe('Result 헬퍼', () => {
  it('ok는 성공 값을 담는다', () => {
    expect(ok(3)).toEqual({ ok: true, value: 3 });
  });

  it('err는 오류 값을 담는다', () => {
    expect(err('boom')).toEqual({ ok: false, error: 'boom' });
  });

  it('ok 플래그로 좁혀 사용할 수 있다', () => {
    const success = parsePositive(2);
    const failure = parsePositive(-1);
    expect(success.ok ? success.value : null).toBe(2);
    expect(failure.ok ? null : failure.error).toBe('must be positive');
  });
});

describe('assertNever', () => {
  it('도달하면 처리되지 않은 값을 담은 오류를 던진다', () => {
    // @ts-expect-error never 매개변수에 문자열을 넘겨 런타임 동작만 검증한다
    expect(() => assertNever('unexpected')).toThrow('Unexpected value: "unexpected"');
  });
});
