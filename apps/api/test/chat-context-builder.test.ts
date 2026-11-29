import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { LlmChatMessage } from '@lcc/core';
import { ModelProfileIdSchema, newMessageId } from '@lcc/shared';
import type { CharacterLang, ChatModelProfile, MessageId, MessageRole, MessageStatus, TokenEstimateMethod } from '@lcc/shared';
import { describe, expect, it, vi } from 'vitest';

import {
  CONTEXT_FIXED_OVERHEAD_TOKENS,
  CONTEXT_MAX_TOKENS,
  CONTEXT_MESSAGE_OVERHEAD_TOKENS,
  CONTEXT_OUTPUT_RESERVE_TOKENS,
  CONTEXT_UNMATCHED_ESTIMATE_PERCENT,
  buildChatContext,
} from '../src/chat-context/context-builder.js';
import type {
  ChatContext,
  ChatContextInput,
  ContextCharacterVersion,
  ContextHistoryMessage,
  ContextOverflowError,
  ContextTokenEstimator,
} from '../src/chat-context/context-builder.js';
import { PLATFORM_TEMPLATES } from '../src/chat-context/platform-templates.js';

// 채팅 컨텍스트 빌더 단위 테스트 (M1 I5, AC1~AC14).
// 결정적인 가짜 추정기(호출 기록 포함)를 쓰므로 토큰 수는 손으로 계산할 수 있다 (DB·토크나이저·네트워크 없음).
// 실제 Qwen3 토크나이저 대비 과소 추정이 없는지는 통합 테스트(context-builder-tokenizer.int.test.ts)가 확인한다.

const SEP = '\n\n';
const TOKENIZER_ID = 'Qwen/Qwen3-8B';
const PROFILE_ID = ModelProfileIdSchema.parse('qwen3-8b');

function profile(numCtx = 16_384, tokenizer = TOKENIZER_ID): Pick<ChatModelProfile, 'id' | 'num_ctx' | 'tokenizer'> {
  return { id: PROFILE_ID, num_ctx: numCtx, tokenizer };
}

// --- 가짜 추정기 ---

type CountFn = (text: string) => number;
interface SpiedEstimator extends ContextTokenEstimator {
  readonly count: ReturnType<typeof vi.fn<CountFn>>;
}

function estimatorOf(
  tokens: CountFn,
  method: TokenEstimateMethod = 'tokenizer',
  tokenizerId: string | null = TOKENIZER_ID,
): SpiedEstimator {
  return { method, tokenizerId, count: vi.fn<CountFn>(tokens) };
}

// 모든 텍스트를 같은 토큰 수로 센다 (손계산용)
function constantEstimator(
  tokens: number,
  method: TokenEstimateMethod = 'tokenizer',
  tokenizerId: string | null = TOKENIZER_ID,
): SpiedEstimator {
  return estimatorOf(() => tokens, method, tokenizerId);
}

// 글자 수(UTF-16 코드 유닛)를 토큰 수로 센다
function lengthEstimator(): SpiedEstimator {
  return estimatorOf((text) => text.length);
}

// --- 입력 구성 ---

function version(overrides: Partial<ContextCharacterVersion> = {}): ContextCharacterVersion {
  return {
    lang: 'ko',
    systemPrompt: '시스템 프롬프트',
    description: '설명',
    personality: '성격',
    scenario: '시나리오',
    exampleDialogs: ['예시 대화 1'],
    postHistoryInstructions: '',
    ...overrides,
  };
}

function message(role: MessageRole, content: string, status: MessageStatus = 'complete'): ContextHistoryMessage {
  return { id: newMessageId(), role, content, status };
}

function baseInput(overrides: Partial<ChatContextInput> = {}): ChatContextInput {
  return {
    characterName: '미나',
    version: version(),
    persona: null,
    profile: profile(),
    history: [],
    latestUserMessage: '안녕',
    estimator: constantEstimator(10),
    ...overrides,
  };
}

function build(overrides: Partial<ChatContextInput> = {}): ChatContext {
  const result = buildChatContext(baseInput(overrides));
  if (!result.ok) {
    throw new Error(`context build failed: ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function buildError(overrides: Partial<ChatContextInput> = {}): ContextOverflowError {
  const result = buildChatContext(baseInput(overrides));
  if (result.ok) {
    throw new Error('context build unexpectedly succeeded');
  }
  return result.error;
}

function contents(messages: readonly LlmChatMessage[]): readonly string[] {
  return messages.map((entry) => entry.content);
}

// 번호가 붙은 완료 메시지 n개 (user/assistant 번갈아, 내용 길이 고정 = 10, 서로 다른 내용)
function numberedHistory(count: number): ContextHistoryMessage[] {
  return Array.from({ length: count }, (_unused, index) =>
    message(index % 2 === 0 ? 'assistant' : 'user', `메시지 ${String(index).padStart(4, '0')}`),
  );
}

// 상수 추정기(본문 10토큰)에서: 메시지 하나 = 10 + 8 = 18, 고정 슬롯은 페르소나 없음 16 + 3 * 18 = 70, 있음 88
const COST = 18;
const FIXED_NO_PERSONA = 70;
const FIXED_WITH_PERSONA = 88;
const RESERVE = 1000;

describe('상수', () => {
  it('플랜이 정한 예산 상수 값이다', () => {
    expect(CONTEXT_OUTPUT_RESERVE_TOKENS).toBe(1000);
    expect(CONTEXT_MAX_TOKENS).toBe(1000);
    expect(CONTEXT_MESSAGE_OVERHEAD_TOKENS).toBe(8);
    expect(CONTEXT_FIXED_OVERHEAD_TOKENS).toBe(16);
    expect(CONTEXT_UNMATCHED_ESTIMATE_PERCENT).toBe(120);
  });
});

describe('AC1: 메시지 배치 순서', () => {
  it('페르소나가 있으면 [system ①, system ②, 기록…, system ⑥, user ⑦] 순서다', () => {
    const history = [message('assistant', '첫 인사'), message('user', '질문'), message('assistant', '대답')];

    const context = build({ persona: { name: '준', description: '' }, history });

    expect(context.messages.map((entry) => entry.role)).toEqual([
      'system',
      'system',
      'assistant',
      'user',
      'assistant',
      'system',
      'user',
    ]);
    expect(contents(context.messages).slice(2, 5)).toEqual(['첫 인사', '질문', '대답']);
    expect(context.messages.at(-1)).toEqual({ role: 'user', content: '안녕' });
  });

  it('페르소나가 없으면 ②가 없다 (system은 ①과 ⑥ 둘뿐)', () => {
    const context = build({ history: [message('user', '질문')] });

    expect(context.messages.map((entry) => entry.role)).toEqual(['system', 'user', 'system', 'user']);
    expect(context.messages.filter((entry) => entry.role === 'system')).toHaveLength(2);
  });

  it('기록이 비어 있어도 고정 슬롯만으로 만들어진다', () => {
    expect(build().messages.map((entry) => entry.role)).toEqual(['system', 'system', 'user']);
    expect(build({ persona: { name: '준', description: '' } }).messages.map((entry) => entry.role)).toEqual([
      'system',
      'system',
      'system',
      'user',
    ]);
  });

  it('프로필(num_ctx, 토크나이저)과 lang에 관계없이 같은 배치다 (분기 없음)', () => {
    const roles = (lang: CharacterLang, numCtx: number, tokenizer: string): readonly string[] =>
      build({
        version: version({ lang }),
        profile: profile(numCtx, tokenizer),
        history: [message('user', 'a'), message('assistant', 'b')],
      }).messages.map((entry) => entry.role);

    const reference = roles('ko', 16_384, TOKENIZER_ID);
    expect(roles('en', 8192, 'mistralai/Mistral-Nemo-Instruct-2407')).toEqual(reference);
    expect(roles('ja', 4096, 'google/gemma-3-12b-it')).toEqual(reference);
  });
});

describe('AC2: 블록 ① (플랫폼 머리말 + 캐릭터 정의)', () => {
  const FULL_KO =
    '지금부터 롤플레이 대화를 합니다. 당신은 미나입니다. 아래 캐릭터 설정에 따라 미나의 입장에서만 말하고 행동하세요. 사용자의 대사나 행동은 대신 쓰지 마세요.' +
    `${SEP}시스템 프롬프트${SEP}설명${SEP}성격${SEP}시나리오${SEP}예시 대화 1`;

  it('ko: 머리말 + "\\n\\n" + [시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화] 정확한 문자열이다', () => {
    const context = build();

    expect(context.messages[0]).toEqual({ role: 'system', content: FULL_KO });
  });

  it('en: 영어 머리말을 쓰고 {{user}} 기본 이름은 User다', () => {
    const context = build({ version: version({ lang: 'en', systemPrompt: 'Be kind.', description: 'A friend.', personality: '', scenario: '', exampleDialogs: [] }) });

    expect(context.messages[0]).toEqual({
      role: 'system',
      content:
        "This is a roleplay conversation. You are 미나. Speak and act only as 미나, following the character definition below. Do not write User's dialogue or actions." +
        `${SEP}Be kind.${SEP}A friend.`,
    });
  });

  it('ja: 일본어 머리말을 쓰고 {{user}} 기본 이름은 User다', () => {
    const context = build({ version: version({ lang: 'ja', systemPrompt: '', description: '説明', personality: '', scenario: '', exampleDialogs: ['例1', '例2'] }) });

    expect(context.messages[0]).toEqual({
      role: 'system',
      content:
        'これからロールプレイの会話を行います。あなたは미나です。以下のキャラクター設定に従い、미나としてのみ話し、行動してください。Userの台詞や行動を代わりに書かないでください。' +
        `${SEP}説明${SEP}例1${SEP}例2`,
    });
  });

  it('비어 있는 필드는 건너뛰고 구분자가 겹치지 않는다', () => {
    const context = build({ version: version({ systemPrompt: '', personality: '', exampleDialogs: ['', '예시', ''] }) });

    const content = context.messages[0]?.content ?? '';
    expect(content.endsWith(`${SEP}설명${SEP}시나리오${SEP}예시`)).toBe(true);
    expect(content).not.toContain(`${SEP}${SEP}`);
    expect(content).not.toContain('\n\n\n');
  });

  it('캐릭터 정의가 모두 비어 있으면 ①은 머리말뿐이다 (끝에 구분자 없음)', () => {
    const context = build({
      version: version({ systemPrompt: '', description: '', personality: '', scenario: '', exampleDialogs: [] }),
    });

    expect(context.messages[0]?.content).toBe(
      '지금부터 롤플레이 대화를 합니다. 당신은 미나입니다. 아래 캐릭터 설정에 따라 미나의 입장에서만 말하고 행동하세요. 사용자의 대사나 행동은 대신 쓰지 마세요.',
    );
  });

  it.each(['ko', 'en', 'ja'] as const)('%s: 템플릿 언어는 입력 version.lang으로 고른다', (lang) => {
    const context = build({ version: version({ lang }) });
    const template = PLATFORM_TEMPLATES[lang];

    // 머리말 첫 문장 (매크로가 나오기 전 부분)
    expect(context.messages[0]?.content.startsWith(template.preamble.split('{{')[0] ?? '')).toBe(true);
    expect(context.messages[0]?.content).toContain(`${SEP}시스템 프롬프트${SEP}`);
  });

  it('postHistoryInstructions는 ①에 들어가지 않는다 (⑥에만 들어간다)', () => {
    const context = build({ version: version({ postHistoryInstructions: '후행 지시 예시' }) });

    expect(context.messages[0]?.content).not.toContain('후행 지시 예시');
  });
});

describe('AC3: 블록 ⑥ (플랫폼 후행 지시 + 캐릭터 후행 지시)', () => {
  it('ko: 후행 지시가 없으면 플랫폼 문구뿐이다 (항상 존재)', () => {
    const context = build();

    expect(context.messages.at(-2)).toEqual({
      role: 'system',
      content:
        '미나의 다음 응답을 한국어로 쓰세요. 미나의 시점에서 대사와 행동을 묘사하고, 응답은 세 문단 이내로 유지하세요.',
    });
  });

  it('ko: 후행 지시가 있으면 "\\n\\n"으로 뒤에 붙고 매크로가 치환된다', () => {
    const context = build({ version: version({ postHistoryInstructions: '{{user}}에게 존댓말을 쓴다. {{char}}는 웃는다.' }) });

    expect(context.messages.at(-2)).toEqual({
      role: 'system',
      content:
        '미나의 다음 응답을 한국어로 쓰세요. 미나의 시점에서 대사와 행동을 묘사하고, 응답은 세 문단 이내로 유지하세요.' +
        `${SEP}사용자에게 존댓말을 쓴다. 미나는 웃는다.`,
    });
  });

  it('en: 영어 문구 + 후행 지시', () => {
    const context = build({ version: version({ lang: 'en', postHistoryInstructions: 'Stay in character.' }) });

    expect(context.messages.at(-2)).toEqual({
      role: 'system',
      content:
        "Write 미나's next reply in English. Describe 미나's dialogue and actions from 미나's point of view, and keep the reply within three paragraphs." +
        `${SEP}Stay in character.`,
    });
  });

  it('ja: 일본어 문구 (후행 지시 없음)', () => {
    const context = build({ version: version({ lang: 'ja' }) });

    expect(context.messages.at(-2)).toEqual({
      role: 'system',
      content:
        '미나の次の返答を日本語で書いてください。미나の視点で台詞と行動を描写し、返答は三段落以内に収めてください。',
    });
  });

  it('⑥은 기록과 ⑦ 사이에 있고 ⑦은 마지막 user 메시지다', () => {
    const context = build({ history: numberedHistory(3), latestUserMessage: '마지막 질문' });

    expect(context.messages.at(-1)).toEqual({ role: 'user', content: '마지막 질문' });
    expect(context.messages.at(-2)?.role).toBe('system');
    expect(context.messages.at(-3)?.content).toBe('메시지 0002');
  });
});

describe('AC4: 블록 ② (페르소나)와 매크로 치환', () => {
  it('ko: 페르소나 이름은 {{user}}로 들어가고 설명이 "\\n\\n"으로 뒤따른다', () => {
    const context = build({ persona: { name: '준', description: '{{user}}는 학생이고 {{char}}의 친구다.' } });

    expect(context.messages[1]).toEqual({
      role: 'system',
      content: `대화 상대의 이름은 준입니다.${SEP}준는 학생이고 미나의 친구다.`,
    });
  });

  it('페르소나 설명이 비어 있으면 ②는 소개 문장뿐이다', () => {
    const context = build({ persona: { name: 'Jun', description: '' }, version: version({ lang: 'en' }) });

    expect(context.messages[1]).toEqual({ role: 'system', content: 'The person you are talking with is Jun.' });
  });

  it('ja 소개 문장', () => {
    const context = build({ persona: { name: 'ジュン', description: '' }, version: version({ lang: 'ja' }) });

    expect(context.messages[1]).toEqual({ role: 'system', content: '会話の相手の名前はジュンです。' });
  });

  it('페르소나가 없으면 {{user}}는 ko에서 "사용자", en/ja에서 "User"다', () => {
    const history = [message('user', '나는 {{user}}')];
    const ko = build({ history, latestUserMessage: '{{user}}', version: version({ lang: 'ko' }) });
    const en = build({ history, latestUserMessage: '{{user}}', version: version({ lang: 'en' }) });
    const ja = build({ history, latestUserMessage: '{{user}}', version: version({ lang: 'ja' }) });

    expect(ko.messages.at(-1)?.content).toBe('사용자');
    expect(ko.messages[1]?.content).toBe('나는 사용자');
    expect(en.messages.at(-1)?.content).toBe('User');
    expect(en.messages[1]?.content).toBe('나는 User');
    expect(ja.messages.at(-1)?.content).toBe('User');
  });

  it('모든 텍스트(①의 캐릭터 정의, 기록, ⑥ 후행 지시, ⑦)에서 {{char}}/{{user}}를 치환한다', () => {
    const context = build({
      persona: { name: '준', description: '' },
      version: version({
        systemPrompt: '{{char}} 시스템',
        description: '{{user}} 설명',
        personality: '{{CHAR}} 성격',
        scenario: '{{User}} 시나리오',
        exampleDialogs: ['{{user}}: 안녕\n{{char}}: 반가워'],
        postHistoryInstructions: '{{char}}-{{user}} 후행',
      }),
      history: [message('assistant', '{{char}}: {{user}}님 어서 오세요'), message('user', '{{USER}}입니다')],
      latestUserMessage: '{{char}}, {{user}}가 왔어',
    });

    const all = contents(context.messages).join('\n');
    expect(all).not.toMatch(/\{\{(?:char|user)\}\}/i);
    expect(context.messages[0]?.content).toContain(`미나 시스템${SEP}준 설명${SEP}미나 성격${SEP}준 시나리오${SEP}준: 안녕\n미나: 반가워`);
    expect(context.messages[2]?.content).toBe('미나: 준님 어서 오세요');
    expect(context.messages[3]?.content).toBe('준입니다');
    expect(context.messages.at(-2)?.content.endsWith(`${SEP}미나-준 후행`)).toBe(true);
    expect(context.messages.at(-1)?.content).toBe('미나, 준가 왔어');
  });

  it('{{ char }}처럼 공백이 있거나 알 수 없는 매크로는 그대로 둔다', () => {
    const context = build({ latestUserMessage: '{{ char }} {{original}} {{char}}' });

    expect(context.messages.at(-1)?.content).toBe('{{ char }} {{original}} 미나');
  });

  it('한 번만 치환한다: 이름이 "{{char}}"인 페르소나는 리터럴로 남고 캐릭터 이름으로 다시 바뀌지 않는다', () => {
    const context = build({
      persona: { name: '{{char}}', description: '{{user}}의 설명' },
      history: [message('user', '{{user}} 발언')],
      latestUserMessage: '{{user}}',
    });

    expect(context.messages[1]?.content).toBe(`대화 상대의 이름은 {{char}}입니다.${SEP}{{char}}의 설명`);
    expect(context.messages[0]?.content).toContain('{{char}}의 대사나 행동은 대신 쓰지 마세요.');
    expect(context.messages[2]?.content).toBe('{{char}} 발언');
    expect(context.messages.at(-1)?.content).toBe('{{char}}');
  });

  it('치환은 캐릭터 이름이 매크로를 담아도 한 번뿐이다 ({{char}} = "{{user}}")', () => {
    const context = build({ characterName: '{{user}}', latestUserMessage: '{{char}}' });

    expect(context.messages.at(-1)?.content).toBe('{{user}}');
  });
});

describe('AC5: 기록의 상태/역할 필터', () => {
  it('complete와 내용이 있는 cancelled만 포함하고 failed/streaming/blocked/빈 cancelled/system 역할은 제외한다', () => {
    const history = [
      message('user', '완료 사용자'),
      message('assistant', '실패 응답', 'failed'),
      message('assistant', '진행 중', 'streaming'),
      message('assistant', '차단됨', 'blocked'),
      message('assistant', '', 'cancelled'),
      message('assistant', '  \n\t ', 'cancelled'),
      message('assistant', '중단 전 일부 응답', 'cancelled'),
      message('system', '기록 속 시스템', 'complete'),
      message('user', '내용 있는 cancelled 사용자', 'cancelled'),
      message('assistant', '완료 응답'),
    ];

    const context = build({ history });

    expect(contents(context.messages).slice(1, -2)).toEqual([
      '완료 사용자',
      '중단 전 일부 응답',
      '내용 있는 cancelled 사용자',
      '완료 응답',
    ]);
    expect(context.includedCount).toBe(4);
    // 필터로 빠진 메시지는 제외 개수에 세지 않는다
    expect(context.excludedCount).toBe(0);
    expect(context.truncated).toBe(false);
  });

  it('중단된 메시지에는 "[중단됨]" 같은 표식을 붙이지 않고 원문 그대로 넣는다', () => {
    const context = build({ history: [message('assistant', '중단 전 일부', 'cancelled')] });

    expect(context.messages[1]).toEqual({ role: 'assistant', content: '중단 전 일부' });
    expect(contents(context.messages).join('\n')).not.toContain('중단됨');
  });

  it('필터로 제외된 메시지는 추정기에 전달되지 않는다', () => {
    const estimator = lengthEstimator();
    build({
      estimator,
      history: [
        message('assistant', '실패 응답 본문', 'failed'),
        message('assistant', '진행 중 본문', 'streaming'),
        message('assistant', '차단 본문', 'blocked'),
        message('assistant', '   ', 'cancelled'),
        message('system', '시스템 본문', 'complete'),
        message('user', '포함되는 본문'),
      ],
    });

    const counted = estimator.count.mock.calls.map(([text]) => text);
    expect(counted).toContain('포함되는 본문');
    for (const excluded of ['실패 응답 본문', '진행 중 본문', '차단 본문', '   ', '시스템 본문']) {
      expect(counted).not.toContain(excluded);
    }
  });

  it('필터로 빠진 메시지는 포함/제외 개수와 firstIncludedMessageId에 영향을 주지 않는다', () => {
    const first = message('user', '가장 오래된 완료');
    const context = build({
      history: [message('assistant', '실패', 'failed'), first, message('assistant', '진행 중', 'streaming')],
    });

    expect(context.includedCount).toBe(1);
    expect(context.excludedCount).toBe(0);
    expect(context.firstIncludedMessageId).toBe(first.id);
  });
});

describe('AC6: 예산과 정확한 계산 (estimate + 예약 <= num_ctx)', () => {
  it('기록 크기와 num_ctx를 바꿔도 estimate + 1000 <= num_ctx이고 estimate는 포함된 메시지 비용의 합과 정확히 같다', () => {
    for (const size of [0, 1, 2, 10, 100, 1000]) {
      for (const numCtx of [1500, 2048, 8192, 16_384]) {
        const eligible = Array.from({ length: size }, (_unused, index) =>
          message(index % 2 === 0 ? 'assistant' : 'user', '가'.repeat((index % 40) + 1)),
        );

        const context = build({
          profile: profile(numCtx),
          history: eligible,
          latestUserMessage: '최신 사용자 메시지',
          estimator: lengthEstimator(),
        });

        // 추정치 = 고정 오버헤드 + 각 메시지(글자 수 + 메시지 오버헤드)
        const expected =
          CONTEXT_FIXED_OVERHEAD_TOKENS +
          context.messages.reduce((sum, entry) => sum + entry.content.length + CONTEXT_MESSAGE_OVERHEAD_TOKENS, 0);
        expect(context.estimatedPromptTokens).toBe(expected);
        expect(context.estimatedPromptTokens + CONTEXT_OUTPUT_RESERVE_TOKENS).toBeLessThanOrEqual(numCtx);
        expect(context.includedCount + context.excludedCount).toBe(size);

        // 포함된 기록은 가장 최신부터의 연속 구간이고, 제외가 있으면 다음 메시지를 더 넣을 수 없다
        // 페르소나가 없으므로 [①, 기록…, ⑥, ⑦]
        const includedContents = contents(context.messages).slice(1, -2);
        expect(includedContents).toEqual(eligible.slice(size - context.includedCount).map((entry) => entry.content));
        if (context.excludedCount > 0) {
          const nextOlder = eligible[size - context.includedCount - 1];
          const nextCost = (nextOlder?.content.length ?? 0) + CONTEXT_MESSAGE_OVERHEAD_TOKENS;
          expect(context.estimatedPromptTokens + nextCost + CONTEXT_OUTPUT_RESERVE_TOKENS).toBeGreaterThan(numCtx);
        }
      }
    }
  });

  it('손계산: 상수 추정기(본문 10) + 페르소나 없음 → 고정 70, 기록 한 개당 18', () => {
    const context = build({ history: numberedHistory(3), profile: profile(16_384) });

    expect(context.estimatedPromptTokens).toBe(FIXED_NO_PERSONA + 3 * COST);
    expect(context.estimatedPromptTokens).toBe(124);
  });

  it('손계산: 페르소나가 있으면 고정 88이다', () => {
    const context = build({ persona: { name: '준', description: '' }, profile: profile(16_384) });

    expect(context.estimatedPromptTokens).toBe(FIXED_WITH_PERSONA);
    expect(context.estimatedPromptTokens).toBe(88);
  });

  it('maxTokens는 항상 1000이고 numCtx는 프로필 값을 그대로 돌려준다', () => {
    const context = build({ profile: profile(12_345) });

    expect(context.maxTokens).toBe(1000);
    expect(context.numCtx).toBe(12_345);
  });
});

describe('AC7: 연속된 최신 구간 (오래된 것부터 버림)', () => {
  it('정확히 k개가 들어가는 경계: 예산이 k개 분이면 k개, 1토큰 모자라면 k-1개다', () => {
    const history = numberedHistory(8);
    const exact = RESERVE + FIXED_NO_PERSONA + 3 * COST;

    const fits = build({ history, profile: profile(exact) });
    const oneShort = build({ history, profile: profile(exact - 1) });

    expect(fits.includedCount).toBe(3);
    expect(fits.excludedCount).toBe(5);
    expect(fits.truncated).toBe(true);
    expect(fits.estimatedPromptTokens).toBe(FIXED_NO_PERSONA + 3 * COST);
    expect(contents(fits.messages).slice(1, -2)).toEqual(['메시지 0005', '메시지 0006', '메시지 0007']);
    expect(fits.firstIncludedMessageId).toBe(history[5]?.id);

    expect(oneShort.includedCount).toBe(2);
    expect(oneShort.excludedCount).toBe(6);
    expect(oneShort.firstIncludedMessageId).toBe(history[6]?.id);
  });

  it('전부 들어가면 truncated는 false이고 firstIncludedMessageId는 가장 오래된 기록이다', () => {
    const history = numberedHistory(4);

    const context = build({ history });

    expect(context.truncated).toBe(false);
    expect(context.includedCount).toBe(4);
    expect(context.excludedCount).toBe(0);
    expect(context.firstIncludedMessageId).toBe(history[0]?.id);
  });

  it('중간의 큰 메시지가 들어가지 않으면 그 앞(더 오래된)의 작은 메시지들이 들어갈 수 있어도 거기서 멈춘다', () => {
    const estimator = estimatorOf((text) => (text.startsWith('큼직한') ? 500 : 10));
    const small1 = message('user', '작은 1');
    const small2 = message('assistant', '작은 2');
    const big = message('user', '큼직한 메시지');
    const small4 = message('assistant', '작은 4');
    const small5 = message('user', '작은 5');
    // 고정 70 + 작은 두 개 36 + 여유 100. 큰 메시지(508)는 안 들어가지만 작은 1, 2는 예산상 들어갈 수 있었다
    const numCtx = RESERVE + FIXED_NO_PERSONA + 2 * COST + 100;

    const context = build({ estimator, history: [small1, small2, big, small4, small5], profile: profile(numCtx) });

    expect(contents(context.messages).slice(1, -2)).toEqual(['작은 4', '작은 5']);
    expect(context.includedCount).toBe(2);
    expect(context.excludedCount).toBe(3);
    expect(context.truncated).toBe(true);
    expect(context.firstIncludedMessageId).toBe(small4.id);
    // 멈춘 뒤에는 더 오래된 메시지를 세지 않는다
    const counted = estimator.count.mock.calls.map(([text]) => text);
    expect(counted).toContain('큼직한 메시지');
    expect(counted).not.toContain('작은 1');
    expect(counted).not.toContain('작은 2');
  });

  it('첫 인사(가장 오래된 assistant 메시지)도 일반 기록이라 예산이 모자라면 제외된다', () => {
    const greeting = message('assistant', '{{char}}의 첫 인사');
    const rest = numberedHistory(4);
    const history = [greeting, ...rest];

    const tight = build({ history, profile: profile(RESERVE + FIXED_NO_PERSONA + 4 * COST) });
    const roomy = build({ history, profile: profile(RESERVE + FIXED_NO_PERSONA + 5 * COST) });

    expect(tight.includedCount).toBe(4);
    expect(tight.excludedCount).toBe(1);
    expect(tight.firstIncludedMessageId).toBe(rest[0]?.id);
    expect(contents(tight.messages)).not.toContain('미나의 첫 인사');
    expect(roomy.includedCount).toBe(5);
    expect(roomy.firstIncludedMessageId).toBe(greeting.id);
    expect(roomy.messages[1]).toEqual({ role: 'assistant', content: '미나의 첫 인사' });
  });

  it('firstIncludedMessageId는 기록이 비어 있으면 null이다', () => {
    const context = build({ history: [] });

    expect(context.firstIncludedMessageId).toBeNull();
    expect(context.includedCount).toBe(0);
    expect(context.excludedCount).toBe(0);
    expect(context.truncated).toBe(false);
  });

  it('firstIncludedMessageId는 필터 후 남는 기록이 없으면 null이다', () => {
    const context = build({
      history: [message('assistant', 'x', 'failed'), message('assistant', '', 'cancelled'), message('system', 's')],
    });

    expect(context.firstIncludedMessageId).toBeNull();
    expect(context.includedCount).toBe(0);
    expect(context.excludedCount).toBe(0);
    expect(context.truncated).toBe(false);
  });

  it('고정 슬롯만 들어가고 기록이 하나도 안 들어가면 firstIncludedMessageId는 null이고 전부 제외로 센다', () => {
    const context = build({ history: numberedHistory(3), profile: profile(RESERVE + FIXED_NO_PERSONA) });

    expect(context.includedCount).toBe(0);
    expect(context.excludedCount).toBe(3);
    expect(context.truncated).toBe(true);
    expect(context.firstIncludedMessageId).toBeNull();
    expect(context.estimatedPromptTokens).toBe(FIXED_NO_PERSONA);
    expect(context.messages).toHaveLength(3);
  });

  it('기록이 매우 많아도(5000개) 최신 구간만 들어가고 순서가 유지된다', () => {
    const history = numberedHistory(5000);

    const context = build({ history, profile: profile(8192) });

    const included = contents(context.messages).slice(1, -2);
    expect(included).toHaveLength(context.includedCount);
    expect(included).toEqual(history.slice(history.length - context.includedCount).map((entry) => entry.content));
    expect(included.at(-1)).toBe('메시지 4999');
    expect(context.includedCount + context.excludedCount).toBe(5000);
  });
});

describe('AC8: 고정 슬롯은 기록이 아무리 많아도 버리지 않는다', () => {
  it('① ② ⑥ ⑦이 모두 남고 기록만 줄어든다', () => {
    const history = numberedHistory(300);

    const context = build({
      persona: { name: '준', description: '설명' },
      history,
      profile: profile(1500),
      latestUserMessage: '꼭 들어가야 하는 마지막 메시지',
    });

    expect(context.excludedCount).toBeGreaterThan(0);
    expect(context.messages[0]?.role).toBe('system');
    expect(context.messages[0]?.content).toContain('시스템 프롬프트');
    expect(context.messages[1]?.content).toContain('대화 상대의 이름은 준입니다.');
    expect(context.messages.at(-2)?.content).toContain('다음 응답을 한국어로 쓰세요');
    expect(context.messages.at(-1)).toEqual({ role: 'user', content: '꼭 들어가야 하는 마지막 메시지' });
  });
});

describe('AC9: 순수성 (입력 불변, 의존성 경계)', () => {
  it('깊게 동결된 입력도 받고 변경하지 않는다', () => {
    const history = numberedHistory(6).map((entry) => Object.freeze(entry));
    const input: ChatContextInput = Object.freeze({
      ...baseInput({
        history: Object.freeze(history),
        persona: Object.freeze({ name: '준', description: '설명' }),
        version: Object.freeze({ ...version(), exampleDialogs: Object.freeze(['예시']) }),
        profile: Object.freeze(profile(2000)),
      }),
    });
    const snapshot = structuredClone({ history, version: input.version, persona: input.persona, latest: input.latestUserMessage });

    const result = buildChatContext(input);

    expect(result.ok).toBe(true);
    expect({ history, version: input.version, persona: input.persona, latest: input.latestUserMessage }).toEqual(snapshot);
  });

  it('context-builder.ts는 @lcc/shared, @lcc/core(타입), 템플릿, 캐릭터 정의 텍스트만 import한다', () => {
    const source = readFileSync(path.join(import.meta.dirname, '..', 'src', 'chat-context', 'context-builder.ts'), 'utf8');

    const specifiers = importSpecifiers(source);

    expect(specifiers.length).toBeGreaterThan(0);
    expect(new Set(specifiers)).toEqual(
      new Set(['@lcc/shared', '@lcc/core', './platform-templates.js', '../characters/character-definition-text.js']),
    );
    // @lcc/core는 타입 전용이다 (런타임 import 없음)
    expect(source).toMatch(/import type \{[^}]*\} from '@lcc\/core';/);
    expect(source).not.toMatch(/^import \{[^}]*\} from '@lcc\/core';/m);
  });

  it('platform-templates.ts는 @lcc/shared 타입만 import한다', () => {
    const source = readFileSync(path.join(import.meta.dirname, '..', 'src', 'chat-context', 'platform-templates.ts'), 'utf8');

    expect(importSpecifiers(source)).toEqual(['@lcc/shared']);
    expect(source).toMatch(/import type \{[^}]*\} from '@lcc\/shared';/);
  });

  it('I/O, 로깅, 시간, 난수 API를 쓰지 않는다 (순수 함수)', () => {
    const source = readFileSync(path.join(import.meta.dirname, '..', 'src', 'chat-context', 'context-builder.ts'), 'utf8');
    const code = source
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('//'))
      .join('\n');

    for (const forbidden of [/\bconsole\./, /\bprocess\./, /\bDate\b/, /Math\.random/, /\bperformance\./, /\bfetch\(/, /\blogger\b/i, /\bawait\b/, /\basync\b/]) {
      expect(code).not.toMatch(forbidden);
    }
  });

  it('프롬프트 본문을 콘솔에 남기지 않는다', () => {
    const spies = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    ];
    try {
      build({ history: numberedHistory(5), latestUserMessage: '비밀 본문 예시' });
      buildChatContext(baseInput({ profile: profile(512) }));
      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });
});

// import/export ... from '...', import '...', import('...'), require('...')의 지정자를 모은다
function importSpecifiers(source: string): readonly string[] {
  const found = new Set<string>();
  const patterns = [
    /^\s*(?:import|export)\s[^;]*?\sfrom\s+['"]([^'"]+)['"]/gm,
    /^\s*import\s+['"]([^'"]+)['"]/gm,
    /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1];
      if (specifier !== undefined) {
        found.add(specifier);
      }
    }
  }
  return [...found];
}

describe('AC10: 프로필별 num_ctx', () => {
  it('같은 기록이라도 num_ctx 16384와 8192에서 포함 개수가 다르고 numCtx를 그대로 돌려준다 (손계산)', () => {
    const history = numberedHistory(2000);

    const large = build({ history, profile: profile(16_384) });
    const small = build({ history, profile: profile(8192) });

    // (16384 - 1000 - 70) / 18 = 850.7 -> 850, (8192 - 1000 - 70) / 18 = 395.6 -> 395
    expect(large.includedCount).toBe(850);
    expect(small.includedCount).toBe(395);
    expect(large.excludedCount).toBe(1150);
    expect(small.excludedCount).toBe(1605);
    expect(large.numCtx).toBe(16_384);
    expect(small.numCtx).toBe(8192);
    expect(large.estimatedPromptTokens).toBe(FIXED_NO_PERSONA + 850 * COST);
    expect(small.estimatedPromptTokens).toBe(FIXED_NO_PERSONA + 395 * COST);
  });

  it('num_ctx 512: 사용 가능 토큰이 0이므로 context_overflow이고 availableTokens는 0이다', () => {
    const error = buildError({ profile: profile(512), history: numberedHistory(3) });

    expect(error).toEqual({ kind: 'context_overflow', requiredTokens: FIXED_NO_PERSONA, availableTokens: 0 });
  });

  it('num_ctx가 예약(1000) 이하여도 음수가 되지 않는다 (availableTokens는 0)', () => {
    expect(buildError({ profile: profile(1000) }).availableTokens).toBe(0);
    expect(buildError({ profile: profile(1) }).availableTokens).toBe(0);
  });
});

describe('AC11: 추정기 종류 보고와 120% 보정', () => {
  it('프로필 토크나이저와 일치하는 토크나이저 추정기는 보정 없이(×1) 센다', () => {
    const context = build({ estimator: constantEstimator(10, 'tokenizer', TOKENIZER_ID), history: numberedHistory(2) });

    expect(context.estimate).toEqual({ method: 'tokenizer', tokenizerId: TOKENIZER_ID, tokenizerMatchesProfile: true });
    expect(context.estimatedPromptTokens).toBe(FIXED_NO_PERSONA + 2 * COST);
  });

  it('휴리스틱 추정기는 method heuristic, 일치 false이고 본문을 120%(올림)로 센다 (오버헤드는 보정하지 않는다)', () => {
    const context = build({ estimator: constantEstimator(10, 'heuristic', null), history: numberedHistory(2) });

    expect(context.estimate).toEqual({ method: 'heuristic', tokenizerId: null, tokenizerMatchesProfile: false });
    // 본문 12 + 오버헤드 8 = 20, 고정 16 + 3 * 20 = 76, 기록 2 * 20
    expect(context.estimatedPromptTokens).toBe(76 + 2 * 20);
  });

  it('토크나이저가 프로필과 다르면 일치 false이고 120%로 센다', () => {
    const context = build({
      estimator: constantEstimator(10, 'tokenizer', 'mistralai/Mistral-Nemo-Instruct-2407'),
      history: numberedHistory(2),
    });

    expect(context.estimate).toEqual({
      method: 'tokenizer',
      tokenizerId: 'mistralai/Mistral-Nemo-Instruct-2407',
      tokenizerMatchesProfile: false,
    });
    expect(context.estimatedPromptTokens).toBe(76 + 2 * 20);
  });

  it('올림을 쓴다: 본문 11토큰 → 13.2 → 14', () => {
    const context = build({ estimator: constantEstimator(11, 'heuristic', null) });

    // 메시지당 14 + 8 = 22, 고정 16 + 3 * 22
    expect(context.estimatedPromptTokens).toBe(16 + 3 * 22);
  });

  it('정수로 나누어떨어지면 올림이 없다: 본문 5토큰 → 6', () => {
    const context = build({ estimator: constantEstimator(5, 'heuristic', null) });

    expect(context.estimatedPromptTokens).toBe(16 + 3 * (6 + 8));
  });

  it('같은 예산에서 보정(불일치)이 있으면 일치할 때보다 기록이 적게 들어간다', () => {
    const history = numberedHistory(50);
    const numCtx = RESERVE + FIXED_NO_PERSONA + 5 * COST;

    const matched = build({ history, profile: profile(numCtx), estimator: constantEstimator(10) });
    const heuristic = build({ history, profile: profile(numCtx), estimator: constantEstimator(10, 'heuristic', null) });

    // 일치: 5개. 휴리스틱: 사용 가능 160 - 고정 76 = 84, 20씩 → 4개
    expect(matched.includedCount).toBe(5);
    expect(heuristic.includedCount).toBe(4);
    expect(heuristic.estimatedPromptTokens).toBe(76 + 4 * 20);
  });

  it('method가 tokenizer라도 tokenizerId가 null이면 일치로 보지 않는다', () => {
    const context = build({ estimator: constantEstimator(10, 'tokenizer', null) });

    expect(context.estimate.tokenizerMatchesProfile).toBe(false);
  });

  it('보정은 본문에만 곱한다: 고정 오버헤드 16과 메시지 오버헤드 8은 그대로다 (본문 0토큰)', () => {
    const context = build({ estimator: constantEstimator(0, 'heuristic', null) });

    expect(context.estimatedPromptTokens).toBe(16 + 3 * 8);
  });
});

describe('AC12: 결정성과 블록 ①의 안정성', () => {
  it('같은 입력을 두 번 넣으면 결과가 깊게 같다', () => {
    const input = baseInput({
      persona: { name: '준', description: '설명' },
      history: numberedHistory(40),
      profile: profile(1400),
      estimator: lengthEstimator(),
    });

    expect(buildChatContext(input)).toStrictEqual(buildChatContext(input));
  });

  it('추정기 호출 기록과 무관하게 같은 결과를 낸다 (새 추정기, 같은 규칙)', () => {
    const history = numberedHistory(40);

    const first = build({ history, estimator: lengthEstimator(), profile: profile(1400) });
    const second = build({ history, estimator: lengthEstimator(), profile: profile(1400) });

    expect(first).toStrictEqual(second);
  });

  it('① 문자열은 기록, 마지막 메시지, 페르소나 설명, 프로필, 추정기가 달라도 바이트 단위로 같다 ({{user}}를 쓰지 않는 정의)', () => {
    // 플랫폼 머리말에는 {{user}}가 있으므로 페르소나 이름은 같게 두고 나머지 입력만 바꾼다
    const plain = version({ systemPrompt: '정의', description: '', personality: '', scenario: '', exampleDialogs: [] });
    const reference = build({ version: plain, persona: { name: '준', description: '' } }).messages[0]?.content;

    const variants: readonly Partial<ChatContextInput>[] = [
      { history: numberedHistory(30) },
      { latestUserMessage: '완전히 다른 마지막 메시지 {{user}} {{char}}' },
      { persona: { name: '준', description: '다른 설명 {{char}}' } },
      { profile: profile(4096, 'other/tokenizer') },
      { estimator: lengthEstimator() },
      { estimator: constantEstimator(3, 'heuristic', null), history: numberedHistory(5) },
    ];
    for (const variant of variants) {
      const context = build({ version: plain, persona: { name: '준', description: '' }, ...variant });
      expect(context.messages[0]?.content).toBe(reference);
    }
    expect(reference).toBeDefined();
  });

  it('① 문자열은 페르소나 없음/있음에서 {{user}} 기본 이름이 같을 때(영어 "User") 같다', () => {
    const en = version({ lang: 'en', systemPrompt: 'Sys', description: '', personality: '', scenario: '', exampleDialogs: [] });

    const none = build({ version: en });
    const named = build({ version: en, persona: { name: 'User', description: '설명' } });

    expect(none.messages[0]).toEqual(named.messages[0]);
  });

  it('① 안의 {{user}}는 페르소나 이름으로 치환된다 (머리말의 {{user}} 포함이라 이름이 다르면 ①도 다르다)', () => {
    const plain = version({ systemPrompt: '정의 {{user}}', description: '', personality: '', scenario: '', exampleDialogs: [] });

    const jun = build({ version: plain, persona: { name: '준', description: '' } }).messages[0]?.content ?? '';
    const sora = build({ version: plain, persona: { name: '소라', description: '' } }).messages[0]?.content ?? '';
    const none = build({ version: plain }).messages[0]?.content ?? '';

    expect(jun).toContain('준의 대사나 행동은 대신 쓰지 마세요.');
    expect(jun.endsWith(`${SEP}정의 준`)).toBe(true);
    expect(sora.endsWith(`${SEP}정의 소라`)).toBe(true);
    expect(none.endsWith(`${SEP}정의 사용자`)).toBe(true);
    // 이름만 다를 뿐 나머지는 바이트 단위로 같다
    expect(jun.replaceAll('준', '소라')).toBe(sora);
  });
});

describe('AC13: 고정 슬롯 초과 (context_overflow)', () => {
  it('경계: 고정 토큰 === 사용 가능 토큰이면 성공하고 기록은 들어가지 않는다', () => {
    const context = build({ history: numberedHistory(2), profile: profile(RESERVE + FIXED_NO_PERSONA) });

    expect(context.estimatedPromptTokens).toBe(FIXED_NO_PERSONA);
    expect(context.includedCount).toBe(0);
    expect(context.excludedCount).toBe(2);
  });

  it('경계: 고정 토큰이 사용 가능 토큰보다 1 많으면 context_overflow이고 필요/가능 토큰을 정확히 알린다', () => {
    const error = buildError({ history: numberedHistory(2), profile: profile(RESERVE + FIXED_NO_PERSONA - 1) });

    expect(error).toEqual({ kind: 'context_overflow', requiredTokens: 70, availableTokens: 69 });
  });

  it('페르소나가 있으면 고정 88로 계산한다', () => {
    const persona = { name: '준', description: '' };

    expect(buildError({ persona, profile: profile(RESERVE + FIXED_WITH_PERSONA - 1) })).toEqual({
      kind: 'context_overflow',
      requiredTokens: 88,
      availableTokens: 87,
    });
    expect(build({ persona, profile: profile(RESERVE + FIXED_WITH_PERSONA) }).estimatedPromptTokens).toBe(88);
  });

  it('오류일 때는 부분 결과가 없다 (Result는 err뿐)', () => {
    const result = buildChatContext(baseInput({ profile: profile(512), history: numberedHistory(3) }));

    expect(result.ok).toBe(false);
    expect(Object.keys(result)).not.toContain('value');
  });

  it('보정이 있으면 같은 num_ctx에서 더 일찍 넘친다 (휴리스틱 고정 76 > 가능 75)', () => {
    const error = buildError({
      estimator: constantEstimator(10, 'heuristic', null),
      profile: profile(RESERVE + 75),
    });

    expect(error).toEqual({ kind: 'context_overflow', requiredTokens: 76, availableTokens: 75 });
  });

  it('긴 ⑦(최신 사용자 메시지) 때문에 넘치는 경우도 같은 오류다', () => {
    const error = buildError({
      estimator: lengthEstimator(),
      profile: profile(2000),
      latestUserMessage: '가'.repeat(5000),
    });

    expect(error.kind).toBe('context_overflow');
    expect(error.availableTokens).toBe(1000);
    expect(error.requiredTokens).toBeGreaterThan(5000);
  });
});

describe('AC14: 추정기 호출 횟수', () => {
  it('고정 슬롯은 각각 한 번만 센다 (페르소나 없음 3회, 있음 4회) — 기록이 없을 때', () => {
    const withoutPersona = lengthEstimator();
    const withPersona = lengthEstimator();

    build({ estimator: withoutPersona });
    build({ estimator: withPersona, persona: { name: '준', description: '' } });

    expect(withoutPersona.count).toHaveBeenCalledTimes(3);
    expect(withPersona.count).toHaveBeenCalledTimes(4);
  });

  it('기록 n개가 전부 들어가면 고정 + n회이고 같은 텍스트를 두 번 세지 않는다', () => {
    const estimator = lengthEstimator();
    const history = numberedHistory(7);

    build({ estimator, history });

    expect(estimator.count).toHaveBeenCalledTimes(3 + 7);
    const counted = estimator.count.mock.calls.map(([text]) => text);
    expect(new Set(counted).size).toBe(counted.length);
  });

  it('일부만 들어가면 고정 + 포함 + 넘친 한 개이고 그보다 오래된 메시지는 세지 않는다', () => {
    const estimator = lengthEstimator();
    const history = numberedHistory(40);
    // 길이 기준: 각 메시지 "메시지 0000" = 8글자 + 8 = 16, 고정 슬롯은 약 270
    const numCtx = RESERVE + 400;

    const context = build({ estimator, history, profile: profile(numCtx) });

    expect(context.excludedCount).toBeGreaterThan(0);
    expect(estimator.count).toHaveBeenCalledTimes(3 + context.includedCount + 1);
    const counted = estimator.count.mock.calls.map(([text]) => text);
    const firstUncounted = history.length - context.includedCount - 1;
    expect(counted).toContain(history[firstUncounted]?.content);
    for (const older of history.slice(0, firstUncounted)) {
      expect(counted).not.toContain(older.content);
    }
    expect(new Set(counted).size).toBe(counted.length);
  });

  it('고정 슬롯이 넘치면(context_overflow) 기록은 하나도 세지 않는다', () => {
    const estimator = lengthEstimator();
    const history = numberedHistory(20);

    buildChatContext(baseInput({ estimator, history, profile: profile(512) }));

    expect(estimator.count).toHaveBeenCalledTimes(3);
    const counted = estimator.count.mock.calls.map(([text]) => text);
    for (const entry of history) {
      expect(counted).not.toContain(entry.content);
    }
  });

  it('추정기에는 매크로가 치환된 최종 텍스트를 넘긴다 (메시지 본문과 같은 문자열)', () => {
    const estimator = lengthEstimator();

    const context = build({
      estimator,
      history: [message('user', '{{user}}와 {{char}}')],
      persona: { name: '준', description: '' },
      latestUserMessage: '{{char}}!',
    });

    const counted = estimator.count.mock.calls.map(([text]) => text);
    expect(counted).toContain('준와 미나');
    expect(counted).toContain('미나!');
    expect(counted).not.toContain('{{user}}와 {{char}}');
    // 추정기가 센 텍스트의 집합 = 결과 메시지 본문의 집합
    expect(new Set(counted)).toEqual(new Set(contents(context.messages)));
  });
});

describe('입력 유형 호환성', () => {
  it('SessionMessageRecord 모양(추가 필드가 있는 레코드)과 읽기 전용 배열을 받는다', () => {
    const record = {
      id: newMessageId(),
      parentId: null,
      role: 'assistant' as const,
      content: '인사',
      status: 'complete' as const,
      modelProfileId: null,
      createdAt: new Date('2026-01-02T03:04:05.678Z'),
      editedAt: null,
    };
    const history: readonly ContextHistoryMessage[] = [record];

    const context = build({ history });

    expect(context.firstIncludedMessageId).toBe(record.id);
    expect(context.messages[1]).toEqual({ role: 'assistant', content: '인사' });
    // 결과 메시지는 role/content만 가진다
    expect(Object.keys(context.messages[1] ?? {}).sort()).toEqual(['content', 'role']);
  });

  it('결과의 firstIncludedMessageId 타입은 MessageId | null이다', () => {
    const id: MessageId | null = build({ history: numberedHistory(1) }).firstIncludedMessageId;

    expect(id).not.toBeNull();
  });
});
