import type { LlmChatMessage } from '@lcc/core';
import { err, macroUserName, ok, substituteMacros } from '@lcc/shared';
import type {
  CharacterLang,
  ChatModelProfile,
  MessageId,
  MessageRole,
  MessageStatus,
  Result,
  TokenEstimateMethod,
} from '@lcc/shared';

import { buildCharacterDefinitionText } from '../characters/character-definition-text.js';
import { PLATFORM_TEMPLATES } from './platform-templates.js';

// 채팅 컨텍스트 빌더 (순수·동기·결정적 함수). I/O, 로깅, Nest 의존성이 없다.
// 프롬프트 본문은 어디에도 기록하지 않는다 (호출자도 결과 메시지를 로그에 남기지 않는다).
//
// 배치 (모든 프로필 공통, 분기 없음):
//   [system ①] [system ② 페르소나가 있을 때] [기록 user/assistant…] [system ⑥] [user ⑦]
// - ① 플랫폼 머리말 + 캐릭터 정의. 머리말에 {{user}}가 있으므로 같은 버전, 같은 캐릭터 이름, 같은 {{user}} 값
//   (페르소나 이름 또는 언어별 기본값)이면 바이트 단위로 같다. 대화마다 페르소나가 고정되므로 대화 안에서는 바뀌지 않는다
// - ② 페르소나 소개 + 페르소나 설명 (페르소나 이름은 {{user}} 치환으로만 들어간다)
// - ⑥ 플랫폼 후행 지시 + 캐릭터의 postHistoryInstructions. 항상 있다
// - ⑦ 최신 사용자 메시지
// 모든 텍스트(기록과 ⑦ 포함)에 {{char}}/{{user}} 매크로를 한 번 치환한다.
//
// 예산: 사용 가능 = max(0, num_ctx - 출력 예약). 고정 슬롯(①②⑥⑦ + 고정 오버헤드)이 넘치면 context_overflow.
// 남은 예산으로 기록을 최신부터 거꾸로 담고, 처음으로 들어가지 않는 메시지에서 멈춘다 (연속된 최신 구간).

// 출력(응답) 생성용으로 남겨 두는 토큰 수
export const CONTEXT_OUTPUT_RESERVE_TOKENS = 1000;
// 요청의 최대 생성 토큰 수 (Ollama num_predict)
export const CONTEXT_MAX_TOKENS = 1000;
// 메시지마다 붙는 채팅 템플릿 오버헤드 (ChatML 래퍼 = 5, 여유 포함)
export const CONTEXT_MESSAGE_OVERHEAD_TOKENS = 8;
// 프롬프트마다 한 번 붙는 오버헤드 (응답 시작 프라이머, /no_think 등)
export const CONTEXT_FIXED_OVERHEAD_TOKENS = 16;
// 추정기가 프로필 토크나이저와 다를 때 본문 토큰 수에 곱하는 비율 (%)
export const CONTEXT_UNMATCHED_ESTIMATE_PERCENT = 120;

const SLOT_SEPARATOR = '\n\n';

// @lcc/adapters의 TokenEstimator가 구조적으로 대입된다
export interface ContextTokenEstimator {
  readonly method: TokenEstimateMethod;
  // 실제 토크나이저 ID. 휴리스틱이면 null
  readonly tokenizerId: string | null;
  count(text: string): number;
}

// @lcc/db의 SessionMessageRecord가 구조적으로 대입된다
export interface ContextHistoryMessage {
  readonly id: MessageId;
  readonly role: MessageRole;
  readonly content: string;
  readonly status: MessageStatus;
}

// @lcc/db의 ChatContextVersionRecord가 구조적으로 대입된다 (대화에 고정된 버전의 내용)
export interface ContextCharacterVersion {
  readonly lang: CharacterLang;
  readonly systemPrompt: string;
  readonly description: string;
  readonly personality: string;
  readonly scenario: string;
  readonly exampleDialogs: readonly string[];
  readonly postHistoryInstructions: string;
}

export interface ChatContextInput {
  // 캐릭터의 현재 이름 ({{char}})
  readonly characterName: string;
  readonly version: ContextCharacterVersion;
  // 페르소나 없음 또는 삭제된 페르소나 → null ({{user}}는 lang 기준 기본 이름)
  readonly persona: { readonly name: string; readonly description: string } | null;
  readonly profile: Pick<ChatModelProfile, 'id' | 'num_ctx' | 'tokenizer'>;
  /**
   * 활성 경로의 메시지를 루트부터 시간 순으로 넘긴다.
   * 최신 사용자 메시지(latestUserMessage로 따로 넘긴다)와 생성 중인(streaming) 리프는 넣지 않는다.
   * 상태/역할 필터(완료, 비어 있지 않은 중단만 포함)는 빌더가 적용한다.
   */
  readonly history: readonly ContextHistoryMessage[];
  readonly latestUserMessage: string;
  readonly estimator: ContextTokenEstimator;
}

export interface ChatContext {
  readonly messages: readonly LlmChatMessage[];
  // excludedCount > 0
  readonly truncated: boolean;
  // 포함/제외된 기록 메시지 수 (상태 필터로 빠진 메시지는 어느 쪽에도 세지 않는다)
  readonly includedCount: number;
  readonly excludedCount: number;
  // 포함된 가장 오래된 기록 메시지. 포함된 기록이 없으면 null
  readonly firstIncludedMessageId: MessageId | null;
  readonly estimatedPromptTokens: number;
  readonly estimate: {
    readonly method: TokenEstimateMethod;
    readonly tokenizerId: string | null;
    readonly tokenizerMatchesProfile: boolean;
  };
  readonly numCtx: number;
  readonly maxTokens: number;
}

export interface ContextOverflowError {
  readonly kind: 'context_overflow';
  readonly requiredTokens: number;
  readonly availableTokens: number;
}

// 기록 포함 조건: user/assistant 역할이고, 완료됐거나 내용이 공백이 아닌 중단 메시지
function isEligibleHistory(message: ContextHistoryMessage): boolean {
  if (message.role !== 'user' && message.role !== 'assistant') {
    return false;
  }
  return message.status === 'complete' || (message.status === 'cancelled' && message.content.trim() !== '');
}

export function buildChatContext(input: ChatContextInput): Result<ChatContext, ContextOverflowError> {
  const { version, persona, profile, estimator } = input;
  const template = PLATFORM_TEMPLATES[version.lang];
  const values = { char: input.characterName, user: macroUserName(persona?.name ?? null, version.lang) };

  const tokenizerMatchesProfile = estimator.method === 'tokenizer' && estimator.tokenizerId === profile.tokenizer;

  // 메시지 하나의 비용 = 본문 추정(불일치면 120%로 올림) + 메시지 오버헤드. 추정기는 메시지마다 한 번만 부른다
  function messageCost(content: string): number {
    const counted = estimator.count(content);
    const contentTokens = tokenizerMatchesProfile
      ? counted
      : Math.ceil((counted * CONTEXT_UNMATCHED_ESTIMATE_PERCENT) / 100);
    return contentTokens + CONTEXT_MESSAGE_OVERHEAD_TOKENS;
  }

  // ① 플랫폼 머리말 + 캐릭터 정의
  const characterSlot: LlmChatMessage = {
    role: 'system',
    content: substituteMacros(
      [template.preamble, buildCharacterDefinitionText(version)].filter((part) => part !== '').join(SLOT_SEPARATOR),
      values,
    ),
  };
  // ② 페르소나
  const personaSlot: LlmChatMessage | null =
    persona === null
      ? null
      : {
          role: 'system',
          content:
            substituteMacros(template.personaIntro, values) +
            (persona.description === '' ? '' : SLOT_SEPARATOR + substituteMacros(persona.description, values)),
        };
  // ⑥ 플랫폼 후행 지시 + 캐릭터의 후행 지시
  const postHistorySlot: LlmChatMessage = {
    role: 'system',
    content:
      substituteMacros(template.postHistory, values) +
      (version.postHistoryInstructions === ''
        ? ''
        : SLOT_SEPARATOR + substituteMacros(version.postHistoryInstructions, values)),
  };
  // ⑦ 최신 사용자 메시지
  const latestSlot: LlmChatMessage = { role: 'user', content: substituteMacros(input.latestUserMessage, values) };

  const availableTokens = Math.max(0, profile.num_ctx - CONTEXT_OUTPUT_RESERVE_TOKENS);
  const fixedTokens =
    CONTEXT_FIXED_OVERHEAD_TOKENS +
    messageCost(characterSlot.content) +
    (personaSlot === null ? 0 : messageCost(personaSlot.content)) +
    messageCost(postHistorySlot.content) +
    messageCost(latestSlot.content);
  if (fixedTokens > availableTokens) {
    return err({ kind: 'context_overflow', requiredTokens: fixedTokens, availableTokens });
  }

  // ④ 기록: 최신부터 거꾸로 담고, 처음으로 들어가지 않는 메시지에서 멈춘다
  const eligible = input.history.filter(isEligibleHistory);
  const historyBudget = availableTokens - fixedTokens;
  // 담은 기록 (최신 → 오래된 순으로 쌓은 뒤 뒤집는다). 치환한 본문은 비용 계산과 결과에 같이 쓴다
  const includedNewestFirst: { readonly id: MessageId; readonly message: LlmChatMessage }[] = [];
  let usedTokens = 0;
  for (let index = eligible.length - 1; index >= 0; index -= 1) {
    const message = eligible[index];
    if (message === undefined) {
      break;
    }
    const content = substituteMacros(message.content, values);
    const cost = messageCost(content);
    if (usedTokens + cost > historyBudget) {
      break;
    }
    usedTokens += cost;
    includedNewestFirst.push({ id: message.id, message: { role: message.role, content } });
  }

  const included = includedNewestFirst.reverse();
  const historyMessages = included.map((entry) => entry.message);
  const excludedCount = eligible.length - included.length;

  return ok({
    messages: [characterSlot, ...(personaSlot === null ? [] : [personaSlot]), ...historyMessages, postHistorySlot, latestSlot],
    truncated: excludedCount > 0,
    includedCount: included.length,
    excludedCount,
    firstIncludedMessageId: included[0]?.id ?? null,
    estimatedPromptTokens: fixedTokens + usedTokens,
    estimate: { method: estimator.method, tokenizerId: estimator.tokenizerId, tokenizerMatchesProfile },
    numCtx: profile.num_ctx,
    maxTokens: CONTEXT_MAX_TOKENS,
  });
}
