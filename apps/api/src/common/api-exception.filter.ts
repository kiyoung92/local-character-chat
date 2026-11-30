import { Catch, HttpException, HttpStatus, Inject, Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { pgErrorCode, pgErrorConstraint } from '@lcc/db';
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
  429: API_ERROR_CODES.TOO_MANY_REQUESTS,
  503: API_ERROR_CODES.SERVICE_UNAVAILABLE,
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

// 5xx 로그에 남길 오류 요약. 메시지와 cause는 넣지 않는다:
// DrizzleQueryError의 메시지는 SQL과 바인딩 파라미터(사용자 입력)를 담고, pg 오류 detail에도 입력 값이 들어간다.
// 스택에서는 머리부(이름: 메시지)를 위치로 잘라 내고, 엄격한 V8 호출 프레임 형식의 줄만 남긴다.
export interface InternalErrorLog {
  readonly errName: string;
  readonly pgCode?: string;
  readonly constraint?: string;
  readonly stack?: string;
}

// V8 호출 프레임: "    at fn (file:line:col)" 또는 "    at file:line:col"
const STACK_FRAME = /^\s+at\s.+(\(.+:\d+:\d+\)|:\d+:\d+)$/;

// 스택 머리부(`${name}: ${message}`)는 메시지가 여러 줄이면 여러 줄에 걸친다.
// 메시지 줄이 프레임처럼 보여도 남지 않도록 패턴이 아니라 위치로 머리부를 잘라 낸다.
function stackWithoutHeader(error: Error, stack: string): string {
  const { message } = error;
  const header = message === '' ? error.name : `${error.name}: ${message}`;
  if (stack.startsWith(header)) {
    return stack.slice(header.length);
  }
  // 스택을 캡처한 뒤 name이 바뀐 경우 등: 머리부 안의 메시지 위치를 찾아 그 뒤만 쓴다
  if (message !== '') {
    const index = stack.indexOf(message);
    if (index !== -1) {
      return stack.slice(index + message.length);
    }
  }
  // 머리부를 찾지 못하면 아래의 엄격한 프레임 패턴만으로 거른다
  return stack;
}

function stackFrames(exception: unknown): string {
  if (!(exception instanceof Error) || typeof exception.stack !== 'string') {
    return '';
  }
  return stackWithoutHeader(exception, exception.stack)
    .split('\n')
    .filter((line) => STACK_FRAME.test(line))
    .join('\n');
}

export function internalErrorLog(exception: unknown): InternalErrorLog {
  const errName = exception instanceof Error ? exception.name : typeof exception;
  const pgCode = pgErrorCode(exception);
  const constraint = pgErrorConstraint(exception);
  const frames = stackFrames(exception);
  return {
    errName,
    ...(pgCode === undefined ? {} : { pgCode }),
    ...(constraint === undefined ? {} : { constraint }),
    ...(frames === '' ? {} : { stack: frames }),
  };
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
    // 종료 중 거부(503 SERVICE_UNAVAILABLE)는 의도된 응답이라 내부 오류로 기록하지 않는다
    if (mapped.status >= 500 && mapped.body.error.code !== API_ERROR_CODES.SERVICE_UNAVAILABLE) {
      // 응답에는 내부 정보를 넣지 않고, 로그에도 요청 값이 섞일 수 있는 메시지/파라미터는 남기지 않는다
      this.logger.error(internalErrorLog(exception), 'request failed with an internal error');
    }
    const { httpAdapter } = this.adapterHost;
    httpAdapter.reply(host.switchToHttp().getResponse(), mapped.body, mapped.status);
  }
}
