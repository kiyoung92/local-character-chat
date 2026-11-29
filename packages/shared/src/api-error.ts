import { z } from 'zod';

// 모든 API 오류 응답의 공통 형식: { error: { code, message, details? } }

// M0에서 서버가 사용하는 오류 코드. 스키마의 code는 확장을 위해 문자열로 둔다.
export const API_ERROR_CODES = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  RESPONSE_VALIDATION_FAILED: 'RESPONSE_VALIDATION_FAILED',
  INTERNAL: 'INTERNAL',
  // Host 헤더가 허용 목록에 없음 (DNS rebinding 방어, 421)
  MISDIRECTED_REQUEST: 'MISDIRECTED_REQUEST',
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
