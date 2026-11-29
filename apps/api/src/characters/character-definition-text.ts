import type { CharacterTokenEstimateInput } from '@lcc/shared';

// 토큰 추정용 캐릭터 정의 텍스트 (순수 함수).
// 프롬프트 블록 ①에 들어가는 순서대로 [시스템 프롬프트, 설명, 성격, 시나리오, ...예시 대화]를 빈 값 없이 "\n\n"으로 잇는다.
// {{char}}/{{user}} 매크로는 치환하지 않고 그대로 센다. 플랫폼 규칙과 채팅 템플릿 오버헤드는 I5 컨텍스트 빌더 전까지 넣지 않는다.

export const CHARACTER_DEFINITION_SEPARATOR = '\n\n';

export function buildCharacterDefinitionText(input: CharacterTokenEstimateInput): string {
  return [input.systemPrompt, input.description, input.personality, input.scenario, ...input.exampleDialogs]
    .filter((part) => part !== '')
    .join(CHARACTER_DEFINITION_SEPARATOR);
}
