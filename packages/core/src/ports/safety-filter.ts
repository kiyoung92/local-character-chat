import type { CharacterId, SessionId } from '@lcc/shared';

// 규칙 기반 안전 필터 포트 (키워드/정규식 + 캐릭터 나이 필드). 동기 함수이며 I/O가 없다.

// minor_sexual은 하드 블록이며 끌 수 없다
export type SafetyCategory = 'minor_sexual' | 'crisis' | 'other';

export interface SafetyContext {
  readonly sessionId: SessionId | null;
  readonly characterId: CharacterId | null;
  // 캐릭터 정의에 명시된 나이 (없으면 null)
  readonly characterAgeYears: number | null;
  readonly lang: string;
}

export type SafetyVerdict =
  | { readonly action: 'allow' }
  | { readonly action: 'block'; readonly category: SafetyCategory; readonly reason: string }
  // 위기 신호: 차단하지 않고 안내 문구를 덧붙인다
  | { readonly action: 'annotate'; readonly category: SafetyCategory; readonly notice: string };

export interface SafetyFilter {
  checkInput(text: string, context: SafetyContext): SafetyVerdict;
  checkOutput(text: string, context: SafetyContext): SafetyVerdict;
}
