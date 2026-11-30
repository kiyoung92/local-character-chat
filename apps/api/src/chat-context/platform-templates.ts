import type { CharacterLang } from '@lcc/shared';

// 언어별 플랫폼 템플릿 (D15). 고정된 캐릭터 버전의 lang으로 고른다.
// - preamble: 블록 ① 맨 앞의 롤플레이 규칙 (캐릭터 정의 앞에 "\n\n"으로 붙는다)
// - personaIntro: 블록 ② 페르소나 소개 (페르소나 이름은 {{user}} 치환으로만 들어간다)
// - postHistory: 블록 ⑥ 응답 길이/언어/시점 지시 (캐릭터의 postHistoryInstructions 앞에 붙는다)
// 매크로는 {{char}}/{{user}}만 쓴다. 문구는 최소·중립이며 안전 정책은 담지 않는다 (Q5=A, 소유자가 PR에서 검토).

export interface PlatformTemplate {
  readonly preamble: string;
  readonly personaIntro: string;
  readonly postHistory: string;
}

export const PLATFORM_TEMPLATES = {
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
} as const satisfies Readonly<Record<CharacterLang, PlatformTemplate>>;
