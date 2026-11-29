import { HttpStatus, Injectable } from '@nestjs/common';
import type { PipeTransform } from '@nestjs/common';
import { API_ERROR_CODES } from '@lcc/shared';
import type { ApiErrorDetail } from '@lcc/shared';
import type { z } from 'zod';

import { ApiHttpException } from './api-http.exception.js';

// zod issue 목록을 API 오류 details로 바꾼다 (입력 값은 포함하지 않는다)
export function toErrorDetails(error: z.ZodError): readonly ApiErrorDetail[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

// 요청 경계 검증 파이프: 실패 시 400 VALIDATION_FAILED
@Injectable()
export class ZodValidationPipe<TSchema extends z.ZodType> implements PipeTransform<unknown, z.output<TSchema>> {
  constructor(private readonly schema: TSchema) {}

  transform(value: unknown): z.output<TSchema> {
    const parsed = this.schema.safeParse(value);
    if (!parsed.success) {
      throw new ApiHttpException(
        HttpStatus.BAD_REQUEST,
        API_ERROR_CODES.VALIDATION_FAILED,
        'Request validation failed',
        toErrorDetails(parsed.error),
      );
    }
    return parsed.data;
  }
}
