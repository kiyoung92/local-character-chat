import { describe, expect, it } from 'vitest';

import { computePromptHash, PROMPT_HASH_VERSION } from '../src/index.js';
import type { CharacterContent } from '@lcc/shared';

// prompt_hash v1 (AC13): 결정적이고, 프롬프트에 영향을 주는 필드와 lang이 바뀌면 달라지며, 이름과는 무관하다.

const base: CharacterContent = {
  description: '예시 설명',
  personality: '예시 성격',
  scenario: '예시 시나리오',
  greeting: '안녕하세요',
  alternateGreetings: ['대체 인사 1', '대체 인사 2'],
  exampleDialogs: ['{{user}}: 안녕\n{{char}}: 반가워요'],
  systemPrompt: '예시 시스템 프롬프트',
  postHistoryInstructions: '예시 지시',
  lang: 'ko',
};

const empty: CharacterContent = {
  description: '',
  personality: '',
  scenario: '',
  greeting: '',
  alternateGreetings: [],
  exampleDialogs: [],
  systemPrompt: '',
  postHistoryInstructions: '',
  lang: 'ko',
};

describe('computePromptHash', () => {
  it('형식 버전 접두사는 lcc.character-prompt.v1이다', () => {
    expect(PROMPT_HASH_VERSION).toBe('lcc.character-prompt.v1');
  });

  // 기대값은 Python(hashlib.sha256 + json.dumps(ensure_ascii=False, separators=(',', ':')))으로 독립 계산했다
  it('골든 벡터: 고정 입력의 해시가 형식(v1)과 정확히 일치한다', () => {
    expect(computePromptHash(base)).toBe('10412d48060cab8eef3b2347e4d6061d3ab028aef7e815047769985dbffe054a');
    expect(computePromptHash(empty)).toBe('83bf9c917005116bc5432cbbf452e0971830297c82b841dfa79e0e165360b2e2');
  });

  it('64자리 소문자 hex다', () => {
    expect(computePromptHash(base)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('같은 내용이면 항상 같은 해시다 (결정적, 객체 생성 순서 무관)', () => {
    const reordered: CharacterContent = {
      lang: 'ko',
      postHistoryInstructions: base.postHistoryInstructions,
      systemPrompt: base.systemPrompt,
      exampleDialogs: [...base.exampleDialogs],
      alternateGreetings: [...base.alternateGreetings],
      greeting: base.greeting,
      scenario: base.scenario,
      personality: base.personality,
      description: base.description,
    };

    expect(computePromptHash(reordered)).toBe(computePromptHash(base));
    expect(computePromptHash(base)).toBe(computePromptHash(base));
  });

  it('이름은 입력에 없으므로 해시와 무관하다 (타입 수준에서도 name 필드가 없다)', () => {
    // CharacterContent에는 name이 없다. 런타임에 추가 속성이 섞여도 해시가 변하지 않는다.
    const withName = { ...base, name: '다른 이름' };

    expect(computePromptHash(withName)).toBe(computePromptHash(base));
  });

  describe('필드별 민감도: 각 필드를 바꾸면 해시가 달라진다', () => {
    const variants: readonly (readonly [string, CharacterContent])[] = [
      ['description', { ...base, description: `${base.description}!` }],
      ['personality', { ...base, personality: `${base.personality}!` }],
      ['scenario', { ...base, scenario: `${base.scenario}!` }],
      ['greeting', { ...base, greeting: `${base.greeting}!` }],
      ['alternateGreetings 항목 수정', { ...base, alternateGreetings: ['대체 인사 1', '대체 인사 3'] }],
      ['alternateGreetings 항목 추가', { ...base, alternateGreetings: [...base.alternateGreetings, '더'] }],
      ['alternateGreetings 순서', { ...base, alternateGreetings: ['대체 인사 2', '대체 인사 1'] }],
      ['exampleDialogs', { ...base, exampleDialogs: ['{{user}}: 다른 대화'] }],
      ['systemPrompt', { ...base, systemPrompt: `${base.systemPrompt}!` }],
      ['postHistoryInstructions', { ...base, postHistoryInstructions: `${base.postHistoryInstructions}!` }],
      ['lang ko -> en', { ...base, lang: 'en' }],
      ['lang ko -> ja', { ...base, lang: 'ja' }],
    ];

    it.each(variants)('%s', (_label, changed) => {
      expect(computePromptHash(changed)).not.toBe(computePromptHash(base));
    });

    it('모든 변형의 해시가 서로 다르다', () => {
      const hashes = new Set([computePromptHash(base), ...variants.map(([, changed]) => computePromptHash(changed))]);

      expect(hashes.size).toBe(variants.length + 1);
    });
  });

  describe('필드 경계가 모호하지 않다 (연결 충돌 방지)', () => {
    it('내용이 한 필드에서 다른 필드로 이동하면 해시가 달라진다', () => {
      const a: CharacterContent = { ...empty, description: 'ab', personality: 'c' };
      const b: CharacterContent = { ...empty, description: 'a', personality: 'bc' };

      expect(computePromptHash(a)).not.toBe(computePromptHash(b));
    });

    it('목록 항목 경계가 달라지면 해시가 달라진다', () => {
      const a: CharacterContent = { ...empty, alternateGreetings: ['ab', 'c'] };
      const b: CharacterContent = { ...empty, alternateGreetings: ['a', 'bc'] };
      const c: CharacterContent = { ...empty, alternateGreetings: ['abc'] };

      expect(new Set([computePromptHash(a), computePromptHash(b), computePromptHash(c)]).size).toBe(3);
    });

    it('대체 인사와 예시 대화에 같은 목록을 넣어도 구분된다', () => {
      const a: CharacterContent = { ...empty, alternateGreetings: ['x'] };
      const b: CharacterContent = { ...empty, exampleDialogs: ['x'] };

      expect(computePromptHash(a)).not.toBe(computePromptHash(b));
    });

    it('빈 문자열 항목, 빈 목록, 공백이 구분된다', () => {
      const hashes = [
        computePromptHash(empty),
        computePromptHash({ ...empty, alternateGreetings: [''] }),
        computePromptHash({ ...empty, description: ' ' }),
      ];

      expect(new Set(hashes).size).toBe(3);
    });
  });

  it('유니코드(이모지, 결합 문자)와 줄바꿈이 있어도 결정적이다', () => {
    const content: CharacterContent = { ...base, description: '😀 é\r\n"인용" \\', exampleDialogs: ['줄1\n줄2'] };

    expect(computePromptHash(content)).toBe(computePromptHash({ ...content }));
    expect(computePromptHash(content)).toMatch(/^[0-9a-f]{64}$/);
  });
});
