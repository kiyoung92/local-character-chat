import { z } from 'zod';

// 모든 API 오류 응답의 공통 형식: { error: { code, message, details? } }

// 서버가 사용하는 오류 코드. 스키마의 code는 확장을 위해 문자열로 둔다.
export const API_ERROR_CODES = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  RESPONSE_VALIDATION_FAILED: 'RESPONSE_VALIDATION_FAILED',
  INTERNAL: 'INTERNAL',
  // Host 헤더가 허용 목록에 없음 (DNS rebinding 방어, 421)
  MISDIRECTED_REQUEST: 'MISDIRECTED_REQUEST',
  // 교차 출처 변경 요청 거부 (CSRF 방어, 403)
  FORBIDDEN: 'FORBIDDEN',
  // 본문이 있는 변경 요청의 Content-Type이 application/json이 아님 (415)
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  // 대상 리소스가 없거나 삭제됨 (404)
  NOT_FOUND: 'NOT_FOUND',
  // 동시 변경 충돌 (409)
  CONFLICT: 'CONFLICT',
} as const;
export type KnownApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

export const ApiErrorDetailSchema = z.object({
  // zod issue path를 '.'으로 이은 값 (루트는 빈 문자열)
  path: z.string(),
  message: z.string(),
});
export type ApiErrorDetail = z.infer<typeof ApiErrorDetailSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string(),
    details: z.array(ApiErrorDetailSchema).readonly().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
