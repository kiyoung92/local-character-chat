import { HttpException } from '@nestjs/common';
import type { ApiError, ApiErrorDetail } from '@lcc/shared';

// 응답 본문이 ApiError 형식으로 확정된 HTTP 예외. ApiExceptionFilter가 본문을 그대로 내보낸다.
export class ApiHttpException extends HttpException {
  readonly body: ApiError;

  constructor(status: number, code: string, message: string, details?: readonly ApiErrorDetail[]) {
    const body: ApiError = {
      error: { code, message, ...(details === undefined ? {} : { details }) },
    };
    super(body, status);
    this.body = body;
  }
}
