import { randomUUID } from 'node:crypto';

import { GenerationIdSchema, ModelProfileIdSchema, SessionIdSchema, newMessageId } from '@lcc/shared';
import type { ChatModelProfile, MessageRole, MessageStatus } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import { buildChatContext } from '../src/chat-context/context-builder.js';
import type { ChatContext, ContextHistoryMessage, ContextTokenEstimator } from '../src/chat-context/context-builder.js';
import { buildGenerationLog } from '../src/chat/generation-log.js';
import type { GenerationLogInput } from '../src/chat/generation-log.js';

// 생성 한 건의 로그 필드 (AC17): 숫자·열거값·ID만 담고, 메시지/캐릭터/페르소나 내용은 어디에도 없다

const PROFILE_ID = ModelProfileIdSchema.parse('qwen3-8b');
const SENTINEL = 'example-sentinel-log-content-7f3a';

const WHITELISTED_KEYS = [
  'contextBuildMs',
  'contextReadMs',
  'estimateMethod',
  'estimateRatio',
  'estimatedPromptTokens',
  'evalCount',
  'excludedCount',
  'finishReason',
  'firstTokenMs',
  'generationId',
  'includedCount',
  'outcome',
  'profileId',
  'promptEvalCachedCount',
  'promptEvalCount',
  'sessionId',
  'tokenizerMatchesProfile',
  'totalMs',
];

function estimator(tokens: number, method: 'tokenizer' | 'heuristic' = 'tokenizer'): ContextTokenEstimator {
  return { method, tokenizerId: method === 'tokenizer' ? 'Qwen/Qwen3-8B' : null, count: () => tokens };
}

function message(role: MessageRole, content: string, status: MessageStatus = 'complete'): ContextHistoryMessage {
  return { id: newMessageId(), role, content, status };
}

function context(options: { readonly history?: readonly ContextHistoryMessage[]; readonly numCtx?: number; readonly method?: 'tokenizer' | 'heuristic' } = {}): ChatContext {
  const profile: Pick<ChatModelProfile, 'id' | 'num_ctx' | 'tokenizer'> = { id: PROFILE_ID, num_ctx: options.numCtx ?? 16_384, tokenizer: 'Qwen/Qwen3-8B' };
  const result = buildChatContext({
    characterName: `${SENTINEL}-character`,
    version: {
      lang: 'ko',
      systemPrompt: `${SENTINEL}-system`,
      description: `${SENTINEL}-description`,
      personality: '',
      scenario: '',
      exampleDialogs: [],
      postHistoryInstructions: '',
    },
    persona: { name: `${SENTINEL}-persona`, description: `${SENTINEL}-persona-description` },
    profile,
    history: options.history ?? [],
    latestUserMessage: `${SENTINEL}-user-message`,
    estimator: estimator(10, options.method),
  });
  if (!result.ok) {
    throw new Error('context build failed');
  }
  return result.value;
}

const USAGE = { promptTokens: 200, promptCachedTokens: 50, completionTokens: 30, promptEvalMs: 11, evalMs: 22, totalMs: 33 };

function input(overrides: Partial<GenerationLogInput> = {}): GenerationLogInput {
  return {
    generationId: GenerationIdSchema.parse(randomUUID()),
    sessionId: SessionIdSchema.parse(randomUUID()),
    profileId: PROFILE_ID,
    outcome: 'complete',
    finishReason: 'stop',
    context: context(),
    usage: USAGE,
    contextReadMs: 3.4,
    contextBuildMs: 1.6,
    firstTokenMs: 250.5,
    totalMs: 1234.4,
    ...overrides,
  };
}

describe('buildGenerationLog', () => {
  it('허용된 필드만 담는다 (화이트리스트와 정확히 같다)', () => {
    expect(Object.keys(buildGenerationLog(input())).sort()).toEqual(WHITELISTED_KEYS);
  });

  it('메시지/캐릭터/페르소나/사용자 텍스트가 직렬화 결과 어디에도 없다 (sentinel)', () => {
    const history = [message('user', `${SENTINEL}-history-user`), message('assistant', `${SENTINEL}-history-assistant`)];

    const serialized = JSON.stringify(buildGenerationLog(input({ context: context({ history }) })));

    expect(serialized).not.toContain(SENTINEL);
    expect(serialized).not.toContain('example-sentinel');
  });

  it('값은 숫자, 불리언, 열거 문자열, UUID, null뿐이다 (임의 문자열 없음)', () => {
    const log = buildGenerationLog(input());

    for (const [key, value] of Object.entries(log)) {
      const type = typeof value;
      expect(['number', 'boolean', 'string'].includes(type) || value === null, key).toBe(true);
      if (typeof value === 'string') {
        // 문자열 필드는 ID이거나 짧은 열거값이다
        expect(value.length, key).toBeLessThanOrEqual(36);
      }
    }
  });

  it('사용량과 컨텍스트 값을 그대로 옮긴다', () => {
    const history = [message('user', 'a'), message('assistant', 'b'), message('user', 'c')];
    const ctx = context({ history });

    const log = buildGenerationLog(input({ context: ctx, finishReason: 'length' }));

    expect(log).toMatchObject({
      outcome: 'complete',
      finishReason: 'length',
      estimatedPromptTokens: ctx.estimatedPromptTokens,
      promptEvalCount: 200,
      promptEvalCachedCount: 50,
      evalCount: 30,
      includedCount: 3,
      excludedCount: 0,
      estimateMethod: 'tokenizer',
      tokenizerMatchesProfile: true,
    });
  });

  it('estimateRatio = promptEvalCount / estimatedPromptTokens (소수 셋째 자리)', () => {
    const ctx = context();
    const log = buildGenerationLog(input({ context: ctx, usage: { ...USAGE, promptTokens: 777 } }));

    expect(log.estimateRatio).toBe(Math.round((777 / ctx.estimatedPromptTokens) * 1000) / 1000);
    expect(String(log.estimateRatio).split('.')[1]?.length ?? 0).toBeLessThanOrEqual(3);
  });

  it('경과 시간은 정수 ms로 반올림한다 (null은 null)', () => {
    const log = buildGenerationLog(input({ contextReadMs: 3.5, contextBuildMs: 1.49, firstTokenMs: 250.5, totalMs: 1234.4 }));

    expect(log).toMatchObject({ contextReadMs: 4, contextBuildMs: 1, firstTokenMs: 251, totalMs: 1234 });
    expect(buildGenerationLog(input({ firstTokenMs: null })).firstTokenMs).toBeNull();
  });

  it('실패(사용량 없음)면 promptEvalCount/cached/evalCount/estimateRatio가 null이고 outcome은 오류 코드다', () => {
    const log = buildGenerationLog(input({ outcome: 'timeout', finishReason: null, usage: null, firstTokenMs: null }));

    expect(log).toMatchObject({
      outcome: 'timeout',
      finishReason: null,
      promptEvalCount: null,
      promptEvalCachedCount: null,
      evalCount: null,
      estimateRatio: null,
      firstTokenMs: null,
    });
  });

  it('제공자가 promptTokens를 보내지 않으면(null) estimateRatio도 null이다', () => {
    const log = buildGenerationLog(input({ usage: { ...USAGE, promptTokens: null, promptCachedTokens: null } }));

    expect(log).toMatchObject({ promptEvalCount: null, promptEvalCachedCount: null, evalCount: 30, estimateRatio: null });
  });

  it('휴리스틱 추정기면 estimateMethod heuristic, tokenizerMatchesProfile false', () => {
    const log = buildGenerationLog(input({ context: context({ method: 'heuristic' }) }));

    expect(log).toMatchObject({ estimateMethod: 'heuristic', tokenizerMatchesProfile: false });
  });

  it('제외된 기록 수를 excludedCount로 낸다 (작은 컨텍스트)', () => {
    const history = Array.from({ length: 20 }, (_unused, index) => message(index % 2 === 0 ? 'user' : 'assistant', `m${String(index)}`));
    // 고정 슬롯 4개 * (10 + 8) + 16 = 88, 사용 가능 = 1300 - 1000 = 300 → 기록은 일부만 들어간다
    const ctx = context({ history, numCtx: 1300 });

    const log = buildGenerationLog(input({ context: ctx }));

    expect(log.excludedCount).toBeGreaterThan(0);
    expect(log.includedCount + log.excludedCount).toBe(20);
  });
});
