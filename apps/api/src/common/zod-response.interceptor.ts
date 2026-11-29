import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { API_ERROR_CODES } from '@lcc/shared';
import { map } from 'rxjs';
import type { Observable } from 'rxjs';
import { z } from 'zod';

import { ApiHttpException } from './api-http.exception.js';
import { ZOD_RESPONSE_SCHEMA } from './zod-response.decorator.js';

// @ZodResponse(schema)가 지정된 핸들러의 응답을 검증한다. 계약 위반은 서버 버그이므로 500으로 응답한다.
@Injectable()
export class ZodResponseInterceptor implements NestInterceptor {
  private readonly logger = new Logger(ZodResponseInterceptor.name);

  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const metadata: unknown = this.reflector.getAllAndOverride(ZOD_RESPONSE_SCHEMA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!(metadata instanceof z.ZodType)) {
      return next.handle();
    }
    const schema = metadata;
    return next.handle().pipe(
      map((body: unknown): unknown => {
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
          this.logger.error(
            { issues: parsed.error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), code: issue.code })) },
            'response validation failed',
          );
          throw new ApiHttpException(
            HttpStatus.INTERNAL_SERVER_ERROR,
            API_ERROR_CODES.RESPONSE_VALIDATION_FAILED,
            'Response validation failed',
          );
        }
        return parsed.data;
      }),
    );
  }
}
