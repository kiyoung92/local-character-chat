import type {
  ComponentDown,
  ComponentHealth,
  HealthErrorCode,
  OllamaHealth,
  OptionalComponentHealth,
} from '@lcc/shared';

// 헬스 체크 프로브 계약. 프로브는 예외를 던지지 않고 항상 상태 값을 돌려줘야 한다
// (HealthService가 제한 시간 초과와 예기치 않은 예외를 down으로 바꿔 한 번 더 보호한다).

export interface ComponentProbe {
  check(signal: AbortSignal): Promise<ComponentHealth>;
}

export interface OllamaProbePort {
  check(signal: AbortSignal): Promise<OllamaHealth>;
}

export interface OptionalComponentProbe {
  check(signal: AbortSignal): Promise<OptionalComponentHealth>;
}

export const POSTGRES_PROBE = Symbol('POSTGRES_PROBE');
export const KAFKA_PROBE = Symbol('KAFKA_PROBE');
export const OLLAMA_PROBE = Symbol('OLLAMA_PROBE');
export const RERANKER_STATUS = Symbol('RERANKER_STATUS');
export const IMAGE_GENERATOR_STATUS = Symbol('IMAGE_GENERATOR_STATUS');

// 정제된 고정 메시지. 원본 오류 메시지(DSN, 호스트, 스택 포함 가능)는 응답에 넣지 않는다.
export const HEALTH_ERROR_MESSAGES: Readonly<Record<HealthErrorCode, string>> = {
  TIMEOUT: 'health check timed out',
  CONNECTION_FAILED: 'connection failed',
  INVALID_RESPONSE: 'unexpected response',
  UNKNOWN: 'health check failed',
};

export function down(code: HealthErrorCode, latencyMs: number, component?: string): ComponentDown {
  const message = component === undefined ? HEALTH_ERROR_MESSAGES[code] : `${component}: ${HEALTH_ERROR_MESSAGES[code]}`;
  return { status: 'down', latencyMs: roundLatency(latencyMs), error: { code, message } };
}

export function roundLatency(ms: number): number {
  return Math.max(0, Math.round(ms));
}

export function elapsedSince(start: number): number {
  return roundLatency(performance.now() - start);
}

// Node 시스템 오류 코드를 헬스 오류 코드로 분류한다
const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  '57P01', // admin_shutdown
  '57P03', // cannot_connect_now
]);

// 헬스 제한 시간 신호(AbortSignal.timeout)가 만료돼 중단됐는지 판별한다.
// AbortSignal.timeout은 name이 'TimeoutError'인 DOMException을 reason으로 남긴다.
function abortedByTimeout(signal: AbortSignal | undefined): boolean {
  if (signal?.aborted !== true) {
    return false;
  }
  const reason: unknown = signal.reason;
  return reason instanceof Error && reason.name === 'TimeoutError';
}

// 중단(abort) 계열 오류: withTimeout의 OperationAbortedError, fetch 등의 AbortError
function isAbortError(error: Error): boolean {
  return error.name === 'OperationAbortedError' || error.name === 'AbortError';
}

// signal: 프로브가 받은 헬스 제한 시간 신호. 중단 오류는 그 신호가 제한 시간으로 만료된 경우에만 TIMEOUT으로 본다.
// 다른 이유의 외부 취소(현재 경로 없음)는 제한 시간 초과로 오인하지 않도록 UNKNOWN으로 남긴다.
export function classifyError(error: unknown, signal?: AbortSignal): HealthErrorCode {
  if (error instanceof Error) {
    if (isAbortError(error)) {
      return abortedByTimeout(signal) ? 'TIMEOUT' : 'UNKNOWN';
    }
    if (/timeout/i.test(error.name) || /timeout|timed out/i.test(error.message)) {
      return 'TIMEOUT';
    }
    if (/connection/i.test(error.name)) {
      return 'CONNECTION_FAILED';
    }
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    if (code !== undefined && CONNECTION_ERROR_CODES.has(code)) {
      return 'CONNECTION_FAILED';
    }
    if (/connect|connection|terminated|broker/i.test(error.message)) {
      return 'CONNECTION_FAILED';
    }
  }
  return 'UNKNOWN';
}

// 서버 로그용 오류 요약 (이름/코드/메시지만, 스택 제외)
export function describeError(error: unknown): { readonly name: string; readonly code?: string; readonly message: string } {
  if (!(error instanceof Error)) {
    return { name: typeof error, message: 'non-error value thrown' };
  }
  const code = 'code' in error && (typeof error.code === 'string' || typeof error.code === 'number') ? String(error.code) : undefined;
  return code === undefined ? { name: error.name, message: error.message } : { name: error.name, code, message: error.message };
}
