// 캐릭터 정의 텍스트 (순수 함수). 편집기 토큰 추정과 컨텍스트 빌더 블록 ①이 함께 쓴다.
// 프롬프트 블록 ①에 들어가는 순서대로 [시스템 프롬프트, 설명, 성격, 시나리오, ...예시 대화]를 빈 값 없이 "\n\n"으로 잇는다.
// {{char}}/{{user}} 매크로는 여기서 치환하지 않는다 (편집기 추정은 원문 그대로 세고, 컨텍스트 빌더는 조립 뒤에 치환한다).
// 편집기 토큰 추정은 작성자가 쓴 필드만 센다 (Q6=B). 플랫폼 템플릿과 메시지 오버헤드는 컨텍스트 빌더가 따로 센다.

export const CHARACTER_DEFINITION_SEPARATOR = '\n\n';

// CharacterTokenEstimateInput과 고정된 버전 레코드가 모두 구조적으로 대입되는 최소 형태
export interface CharacterDefinitionParts {
  readonly systemPrompt: string;
  readonly description: string;
  readonly personality: string;
  readonly scenario: string;
  readonly exampleDialogs: readonly string[];
}

export function buildCharacterDefinitionText(input: CharacterDefinitionParts): string {
  return [input.systemPrompt, input.description, input.personality, input.scenario, ...input.exampleDialogs]
    .filter((part) => part !== '')
    .join(CHARACTER_DEFINITION_SEPARATOR);
}
