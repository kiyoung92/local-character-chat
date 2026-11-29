import { HttpStatus } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ApiHttpException } from '../src/common/api-http.exception.js';
import { ZodValidationPipe, toErrorDetails } from '../src/common/zod-validation.pipe.js';

const BodySchema = z.object({
  name: z.string().min(1, { error: 'name is required' }),
  age: z.number().int().min(0).default(18),
  tags: z.array(z.object({ label: z.string().min(1) })).default([]),
});

function catchHttp(run: () => unknown): ApiHttpException {
  try {
    run();
  } catch (error: unknown) {
    if (error instanceof ApiHttpException) {
      return error;
    }
    throw error;
  }
  throw new Error('expected the pipe to throw');
}

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(BodySchema);

  it('올바른 입력은 파싱된 값(기본값 적용)을 돌려준다', () => {
    expect(pipe.transform({ name: 'Example Name' })).toEqual({ name: 'Example Name', age: 18, tags: [] });
  });

  it('알 수 없는 키는 제거한다', () => {
    expect(pipe.transform({ name: 'Example Name', extra: 'x' })).toEqual({ name: 'Example Name', age: 18, tags: [] });
  });

  it('실패하면 400 VALIDATION_FAILED와 경로가 담긴 details를 가진 예외를 던진다', () => {
    const exception = catchHttp(() => pipe.transform({ name: '', age: -1 }));

    expect(exception.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(exception.body.error.code).toBe('VALIDATION_FAILED');
    expect(exception.body.error.message).toBe('Request validation failed');
    const paths = (exception.body.error.details ?? []).map((detail) => detail.path).sort();
    expect(paths).toEqual(['age', 'name']);
    expect(exception.body.error.details).toContainEqual({ path: 'name', message: 'name is required' });
  });

  it('중첩 배열 경로는 점으로 이어 붙인다', () => {
    const exception = catchHttp(() => pipe.transform({ name: 'A', tags: [{ label: 'ok' }, { label: '' }] }));
    expect((exception.body.error.details ?? []).map((detail) => detail.path)).toEqual(['tags.1.label']);
  });

  it('최상위 타입이 틀리면 path는 빈 문자열이다', () => {
    const exception = catchHttp(() => pipe.transform('not an object'));
    expect(exception.body.error.details).toEqual([{ path: '', message: 'Invalid input: expected object, received string' }]);
  });

  it('null/undefined 입력도 400으로 처리한다', () => {
    expect(catchHttp(() => pipe.transform(null)).getStatus()).toBe(400);
    expect(catchHttp(() => pipe.transform(undefined)).getStatus()).toBe(400);
  });

  it('오류 응답에 입력 값을 되돌려 보내지 않는다', () => {
    const exception = catchHttp(() => pipe.transform({ name: 'ok', age: 'example-secret-input' }));
    expect(JSON.stringify(exception.body)).not.toContain('example-secret-input');
  });
});

describe('toErrorDetails', () => {
  it('zod 이슈를 path/message 쌍으로 바꾼다', () => {
    const parsed = z.object({ a: z.object({ b: z.string() }) }).safeParse({ a: { b: 1 } });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(toErrorDetails(parsed.error)).toEqual([{ path: 'a.b', message: 'Invalid input: expected string, received number' }]);
    }
  });
});

describe('ApiHttpException', () => {
  it('details가 없으면 키 자체를 만들지 않는다', () => {
    const exception = new ApiHttpException(500, 'INTERNAL', 'x');
    expect(exception.body).toEqual({ error: { code: 'INTERNAL', message: 'x' } });
    expect('details' in exception.body.error).toBe(false);
  });
});
