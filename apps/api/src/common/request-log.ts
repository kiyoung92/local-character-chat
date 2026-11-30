import { IDEMPOTENCY_KEY_HEADER } from '@lcc/shared';

// 요청 로그(pino-http req 직렬화 결과)에서 값을 남기면 안 되는 헤더를 가린다.
// Idempotency-Key는 자격 증명은 아니지만 클라이언트가 만든 요청 식별 값이라 로그에 남기지 않는다 (ID/숫자만 기록 규칙).
export const REDACTED_REQUEST_HEADERS: readonly string[] = [IDEMPOTENCY_KEY_HEADER];
export const REDACTED_HEADER_VALUE = '[REDACTED]';

export function redactRequestLogHeaders(serialized: unknown): unknown {
  if (typeof serialized !== 'object' || serialized === null || !('headers' in serialized)) {
    return serialized;
  }
  const { headers } = serialized;
  if (typeof headers !== 'object' || headers === null) {
    return serialized;
  }
  const present = REDACTED_REQUEST_HEADERS.filter((name) => name in headers);
  if (present.length === 0) {
    return serialized;
  }
  const redacted: Record<string, unknown> = { ...headers };
  for (const name of present) {
    redacted[name] = REDACTED_HEADER_VALUE;
  }
  return { ...serialized, headers: redacted };
}
