// 사용자 입력 텍스트 공통 규칙 (index.ts에서 내보내지 않는 내부 모듈)

// PostgreSQL text/jsonb 컬럼은 NUL(\u0000)을 저장할 수 없다 (SQLSTATE 22021/22P05 → 500).
// 경계에서 미리 거부해 400 VALIDATION_FAILED로 응답하게 한다.
export const DISALLOWED_CHARACTER_MESSAGE = '사용할 수 없는 문자가 포함되어 있습니다.';

export const hasNoNulCharacter = (s: string): boolean => !s.includes('\u0000');

// NUL과 짝 없는 서로게이트(lone surrogate)를 모두 거부한다.
// 짝 없는 서로게이트는 UTF-8로 인코딩할 수 없어 저장 시 U+FFFD로 바뀌거나 오류가 난다.
export const isStorableText = (s: string): boolean => hasNoNulCharacter(s) && s.isWellFormed();
