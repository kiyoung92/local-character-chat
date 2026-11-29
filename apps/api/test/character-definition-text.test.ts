import { describe, expect, it } from 'vitest';

import {
  CHARACTER_DEFINITION_SEPARATOR,
  buildCharacterDefinitionText,
} from '../src/characters/character-definition-text.js';
import type { CharacterDefinitionParts } from '../src/characters/character-definition-text.js';

// buildCharacterDefinitionText 회귀: I5에서 매개변수를 읽기 전용 최소 형태(CharacterDefinitionParts)로 넓혔다.
// 출력은 그대로여야 한다 (편집기 토큰 추정과 컨텍스트 빌더 블록 ①이 같은 함수를 쓴다).

describe('buildCharacterDefinitionText', () => {
  it('구분자는 빈 줄 하나("\\n\\n")다', () => {
    expect(CHARACTER_DEFINITION_SEPARATOR).toBe('\n\n');
  });

  it('[시스템 프롬프트, 설명, 성격, 시나리오, ...예시 대화] 순서로 이어 붙인다', () => {
    const text = buildCharacterDefinitionText({
      systemPrompt: '시스템',
      description: '설명',
      personality: '성격',
      scenario: '시나리오',
      exampleDialogs: ['예시 1', '예시 2'],
    });
    expect(text).toBe('시스템\n\n설명\n\n성격\n\n시나리오\n\n예시 1\n\n예시 2');
  });

  it('빈 문자열 필드와 빈 예시 대화는 건너뛴다 (구분자가 겹치지 않는다)', () => {
    expect(
      buildCharacterDefinitionText({
        systemPrompt: '',
        description: '설명',
        personality: '',
        scenario: '시나리오',
        exampleDialogs: ['', '예시', ''],
      }),
    ).toBe('설명\n\n시나리오\n\n예시');
    expect(
      buildCharacterDefinitionText({ systemPrompt: '', description: '', personality: '', scenario: '', exampleDialogs: [] }),
    ).toBe('');
  });

  it('공백만 있는 필드는 비어 있지 않은 값으로 취급해 그대로 둔다 (원문 보존, 치환 없음)', () => {
    expect(
      buildCharacterDefinitionText({
        systemPrompt: ' ',
        description: '{{char}}와 {{user}}',
        personality: '',
        scenario: '',
        exampleDialogs: [],
      }),
    ).toBe(' \n\n{{char}}와 {{user}}');
  });

  it('읽기 전용 입력(as const 튜플, 동결된 객체/배열)을 받고 입력을 바꾸지 않는다', () => {
    const exampleDialogs = Object.freeze(['예시 A', '예시 B'] as const);
    const input: CharacterDefinitionParts = Object.freeze({
      systemPrompt: '시스템',
      description: '설명',
      personality: '성격',
      scenario: '시나리오',
      exampleDialogs,
    });

    const text = buildCharacterDefinitionText(input);

    expect(text).toBe('시스템\n\n설명\n\n성격\n\n시나리오\n\n예시 A\n\n예시 B');
    expect(input.exampleDialogs).toEqual(['예시 A', '예시 B']);
    expect(Object.isFrozen(input)).toBe(true);
  });

  it('추가 필드가 있는 입력(편집기 요청, 고정 버전 레코드 모양)도 받고 추가 필드는 무시한다', () => {
    const versionLike = {
      id: 'example-id',
      versionNo: 3,
      lang: 'ko',
      postHistoryInstructions: '후행 지시 (제외)',
      systemPrompt: '시스템',
      description: '설명',
      personality: '',
      scenario: '',
      exampleDialogs: ['예시'] as readonly string[],
    };
    expect(buildCharacterDefinitionText(versionLike)).toBe('시스템\n\n설명\n\n예시');
  });

  it('같은 입력이면 같은 출력이다 (결정적)', () => {
    const input: CharacterDefinitionParts = {
      systemPrompt: 'a',
      description: 'b',
      personality: 'c',
      scenario: 'd',
      exampleDialogs: ['e'],
    };
    expect(buildCharacterDefinitionText(input)).toBe(buildCharacterDefinitionText({ ...input }));
  });
});
