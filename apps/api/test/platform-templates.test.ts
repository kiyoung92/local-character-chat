import { CHARACTER_LANGS } from '@lcc/shared';
import type { CharacterLang } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import { PLATFORM_TEMPLATES } from '../src/chat-context/platform-templates.js';

// 언어별 플랫폼 템플릿 (D15). 문구는 소유자가 PR에서 검토하는 원문이므로 정확한 텍스트를 고정한다.

const LANGS: readonly CharacterLang[] = ['ko', 'en', 'ja'];
const FIELDS = ['preamble', 'personaIntro', 'postHistory'] as const;

const EXPECTED = {
  ko: {
    preamble:
      '지금부터 롤플레이 대화를 합니다. 당신은 {{char}}입니다. 아래 캐릭터 설정에 따라 {{char}}의 입장에서만 말하고 행동하세요. {{user}}의 대사나 행동은 대신 쓰지 마세요.',
    personaIntro: '대화 상대의 이름은 {{user}}입니다.',
    postHistory:
      '{{char}}의 다음 응답을 한국어로 쓰세요. {{char}}의 시점에서 대사와 행동을 묘사하고, 응답은 세 문단 이내로 유지하세요.',
  },
  en: {
    preamble:
      "This is a roleplay conversation. You are {{char}}. Speak and act only as {{char}}, following the character definition below. Do not write {{user}}'s dialogue or actions.",
    personaIntro: 'The person you are talking with is {{user}}.',
    postHistory:
      "Write {{char}}'s next reply in English. Describe {{char}}'s dialogue and actions from {{char}}'s point of view, and keep the reply within three paragraphs.",
  },
  ja: {
    preamble:
      'これからロールプレイの会話を行います。あなたは{{char}}です。以下のキャラクター設定に従い、{{char}}としてのみ話し、行動してください。{{user}}の台詞や行動を代わりに書かないでください。',
    personaIntro: '会話の相手の名前は{{user}}です。',
    postHistory:
      '{{char}}の次の返答を日本語で書いてください。{{char}}の視点で台詞と行動を描写し、返答は三段落以内に収めてください。',
  },
} as const satisfies Record<CharacterLang, Record<(typeof FIELDS)[number], string>>;

describe('PLATFORM_TEMPLATES: 구조', () => {
  it('지원하는 모든 언어(ko/en/ja)에 대한 템플릿이 정확히 하나씩 있다', () => {
    expect(Object.keys(PLATFORM_TEMPLATES).sort()).toEqual([...CHARACTER_LANGS].sort());
    expect(Object.keys(PLATFORM_TEMPLATES).sort()).toEqual(['en', 'ja', 'ko']);
  });

  it.each(LANGS)('%s: 필드는 preamble/personaIntro/postHistory뿐이고 모두 비어 있지 않다', (lang) => {
    const template = PLATFORM_TEMPLATES[lang];
    expect(Object.keys(template).sort()).toEqual([...FIELDS].sort());
    for (const field of FIELDS) {
      expect(template[field].trim()).not.toBe('');
    }
  });

  it.each(LANGS)('%s: 앞뒤 공백이 없고 NUL 문자가 없으며 줄바꿈 없는 한 문단이다', (lang) => {
    for (const field of FIELDS) {
      const text = PLATFORM_TEMPLATES[lang][field];
      expect(text).toBe(text.trim());
      expect(text).not.toContain('\u0000');
      expect(text).not.toContain('\n');
    }
  });

  it.each(LANGS)('%s: 매크로는 {{char}}/{{user}}만 쓰고 다른 중괄호가 없다', (lang) => {
    for (const field of FIELDS) {
      const text = PLATFORM_TEMPLATES[lang][field];
      const macros = text.match(/\{\{[^}]*\}\}/g) ?? [];
      for (const macro of macros) {
        expect(['{{char}}', '{{user}}']).toContain(macro);
      }
      // 매크로를 제거하면 남는 중괄호가 없다 (닫히지 않은 매크로 방지)
      expect(text.replace(/\{\{(?:char|user)\}\}/g, '')).not.toMatch(/[{}]/);
    }
  });

  it.each(LANGS)('%s: preamble과 postHistory는 {{char}}를 쓰고 personaIntro는 {{user}}를 쓴다', (lang) => {
    const template = PLATFORM_TEMPLATES[lang];
    expect(template.preamble).toContain('{{char}}');
    expect(template.preamble).toContain('{{user}}');
    expect(template.postHistory).toContain('{{char}}');
    expect(template.personaIntro).toContain('{{user}}');
  });

  it('언어마다 postHistory(응답 언어 지시)가 서로 다르다', () => {
    const postHistories = LANGS.map((lang) => PLATFORM_TEMPLATES[lang].postHistory);
    expect(new Set(postHistories).size).toBe(LANGS.length);
    expect(PLATFORM_TEMPLATES.ko.postHistory).toContain('한국어');
    expect(PLATFORM_TEMPLATES.en.postHistory).toContain('English');
    expect(PLATFORM_TEMPLATES.ja.postHistory).toContain('日本語');
  });

  it('언어마다 preamble과 personaIntro도 서로 다르다', () => {
    expect(new Set(LANGS.map((lang) => PLATFORM_TEMPLATES[lang].preamble)).size).toBe(LANGS.length);
    expect(new Set(LANGS.map((lang) => PLATFORM_TEMPLATES[lang].personaIntro)).size).toBe(LANGS.length);
  });
});

describe('PLATFORM_TEMPLATES: 소유자 검토 원문 (정확히 일치)', () => {
  it.each(LANGS)('%s: 원문이 승인된 문구와 바이트 단위로 같다', (lang) => {
    expect(PLATFORM_TEMPLATES[lang]).toStrictEqual(EXPECTED[lang]);
  });
});
