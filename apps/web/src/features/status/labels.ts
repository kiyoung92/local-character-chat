import type { HealthErrorCode, HealthStatus, OptionalComponentStatus } from '@lcc/shared';

// 상태 표시 문구와 색상 톤. 색만으로 구분하지 않도록 항상 텍스트 라벨과 함께 쓴다.

export type StatusTone = 'ok' | 'warn' | 'down' | 'neutral';

export const OVERALL_STATUS_LABELS: Record<HealthStatus, string> = {
  ok: '정상',
  degraded: '일부 기능 저하',
  down: '중단',
};

export const OVERALL_STATUS_TONES: Record<HealthStatus, StatusTone> = {
  ok: 'ok',
  degraded: 'warn',
  down: 'down',
};

export const OPTIONAL_STATUS_LABELS: Record<OptionalComponentStatus, string> = {
  disabled: '비활성',
  'not-installed': '미설치',
  up: '정상',
  down: '중단',
};

export const OPTIONAL_STATUS_TONES: Record<OptionalComponentStatus, StatusTone> = {
  disabled: 'neutral',
  'not-installed': 'neutral',
  up: 'ok',
  down: 'down',
};

export const HEALTH_ERROR_LABELS: Record<HealthErrorCode, string> = {
  TIMEOUT: '응답 시간 초과',
  CONNECTION_FAILED: '연결 실패',
  INVALID_RESPONSE: '잘못된 응답',
  UNKNOWN: '알 수 없는 오류',
};

const timeFormatter = new Intl.DateTimeFormat('ko-KR', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

export function formatTime(date: Date): string {
  return timeFormatter.format(date);
}

export function formatLatency(latencyMs: number): string {
  return `${String(Math.round(latencyMs))} ms`;
}
