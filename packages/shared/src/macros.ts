import type { CharacterLang } from './enums.js';

// {{char}}/{{user}} 매크로 치환. 웹(첫 인사·미리보기 표시)과 이후 프롬프트 조립(I5)이 같은 함수를 쓴다.
// - 토큰은 대소문자를 구분하지 않는다 ({{CHAR}}, {{User}}도 치환)
// - 한 번만 치환한다: 치환된 값은 다시 검사하지 않으므로 이름이 '{{char}}'인 페르소나도 그대로 남는다
// - 중괄호 안 공백({{ char }})과 다른 매크로({{original}} 등)는 그대로 둔다
// - 결과는 평문이다 (HTML 이스케이프/파싱 없음). 호출자는 텍스트 노드로만 렌더링한다

export interface MacroValues {
  readonly char: string;
  readonly user: string;
}

const MACRO_PATTERN = /\{\{(?:char|user)\}\}/gi;

export function substituteMacros(text: string, values: MacroValues): string {
  return text.replace(MACRO_PATTERN, (match: string) =>
    match.slice(2, -2).toLowerCase() === 'char' ? values.char : values.user,
  );
}

// 페르소나가 없을 때 {{user}} 대체 이름 (고정된 캐릭터 버전의 lang 기준)
export const DEFAULT_USER_NAME_KO = '사용자';
export const DEFAULT_USER_NAME_OTHER = 'User';

export function macroUserName(personaName: string | null, lang: CharacterLang): string {
  if (personaName !== null) {
    return personaName;
  }
  return lang === 'ko' ? DEFAULT_USER_NAME_KO : DEFAULT_USER_NAME_OTHER;
}
