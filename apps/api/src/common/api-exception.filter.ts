import { Catch, HttpException, HttpStatus, Inject, Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { API_ERROR_CODES } from '@lcc/shared';
import type { ApiError } from '@lcc/shared';

import { ApiHttpException } from './api-http.exception.js';

// 상태 코드별 기본 오류 코드
const CODE_BY_STATUS: Readonly<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: API_ERROR_CODES.FORBIDDEN,
  404: API_ERROR_CODES.NOT_FOUND,
  405: 'METHOD_NOT_ALLOWED',
  406: 'NOT_ACCEPTABLE',
  409: API_ERROR_CODES.CONFLICT,
  413: 'PAYLOAD_TOO_LARGE',
  415: API_ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
  422: 'UNPROCESSABLE_ENTITY',
  429: 'TOO_MANY_REQUESTS',
};

const INTERNAL_MESSAGE = 'Internal server error';

function apiError(code: string, message: string): ApiError {
  return { error: { code, message } };
}

function codeForStatus(status: number): string {
  return CODE_BY_STATUS[status] ?? (status >= 500 ? API_ERROR_CODES.INTERNAL : 'HTTP_ERROR');
}

// Fastify가 던지는 4xx 오류(본문 파싱 실패 등)는 statusCode 속성을 가진다
function clientErrorStatus(exception: unknown): number | undefined {
  if (typeof exception === 'object' && exception !== null && 'statusCode' in exception) {
    const { statusCode } = exception;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return statusCode;
    }
  }
  return undefined;
}

export interface MappedError {
  readonly status: number;
  readonly body: ApiError;
}

// 모든 예외를 ApiError 형식으로 바꾼다. 응답 본문에는 스택이나 내부 정보를 넣지 않는다.
export function mapException(exception: unknown): MappedError {
  if (exception instanceof ApiHttpException) {
    return { status: exception.getStatus(), body: exception.body };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const message = status >= 500 ? INTERNAL_MESSAGE : exception.message;
    return { status, body: apiError(codeForStatus(status), message) };
  }
  const clientStatus = clientErrorStatus(exception);
  if (clientStatus !== undefined) {
    return { status: clientStatus, body: apiError(codeForStatus(clientStatus), 'Bad request') };
  }
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    body: apiError(API_ERROR_CODES.INTERNAL, INTERNAL_MESSAGE),
  };
}

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  constructor(@Inject(HttpAdapterHost) private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const mapped = mapException(exception);
    if (mapped.status >= 500) {
      // 스택은 로그에만 남긴다
      this.logger.error({ err: exception }, 'request failed with an internal error');
    }
    const { httpAdapter } = this.adapterHost;
    httpAdapter.reply(host.switchToHttp().getResponse(), mapped.body, mapped.status);
  }
}
