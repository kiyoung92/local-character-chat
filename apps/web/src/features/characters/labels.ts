import type { CharacterLang } from '@lcc/shared';

// 캐릭터 화면의 필드/언어 라벨

export const CHARACTER_LANG_LABELS: Readonly<Record<CharacterLang, string>> = {
  ko: '한국어',
  en: 'English',
  ja: '日本語',
};

export const FIELD_LABELS = {
  name: '이름',
  description: '설명',
  personality: '성격',
  scenario: '시나리오',
  greeting: '첫 인사',
  alternateGreetings: '대체 인사',
  exampleDialogs: '예시 대화',
  lang: '언어',
  systemPrompt: '시스템 프롬프트',
  postHistoryInstructions: '대화 기록 뒤 지시',
} as const;
