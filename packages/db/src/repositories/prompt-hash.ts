import { createHash } from 'node:crypto';

import type { CharacterContent } from '@lcc/shared';

// character_versions.prompt_hash 계산 (순수 함수).
// 프롬프트에 영향을 주는 필드와 lang을 고정 순서의 JSON 배열로 직렬화한 UTF-8 바이트의 sha256(소문자 hex)이다.
// 이름(name)은 넣지 않는다: 이름 변경은 버전을 만들지 않고 기존 세션의 다음 턴부터 반영된다 (ADR-027).
// creator_notes, source_card도 프롬프트에 들어가지 않으므로 제외한다.
// 직렬화 형식을 바꾸면 기존 해시와 비교할 수 없으므로 접두사 버전을 올린다.

export const PROMPT_HASH_VERSION = 'lcc.character-prompt.v1';

export function computePromptHash(content: CharacterContent): string {
  const canonical = JSON.stringify([
    PROMPT_HASH_VERSION,
    content.lang,
    content.description,
    content.personality,
    content.scenario,
    content.greeting,
    content.alternateGreetings,
    content.exampleDialogs,
    content.systemPrompt,
    content.postHistoryInstructions,
  ]);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
