import { existsSync } from 'node:fs';
import path from 'node:path';

import { TOKENIZER_MANIFEST, createTokenEstimator, tokenizerDirectory } from '@lcc/adapters';
import type { TokenEstimator } from '@lcc/adapters';
import type { LlmChatMessage } from '@lcc/core';
import {
  CHARACTER_DESCRIPTION_MAX_LENGTH,
  CHARACTER_EXAMPLE_DIALOGS_MAX_COUNT,
  CHARACTER_LIST_ENTRY_MAX_LENGTH,
  CHARACTER_POST_HISTORY_MAX_LENGTH,
  CHARACTER_TEXT_MAX_LENGTH,
  ModelProfileIdSchema,
  PERSONA_DESCRIPTION_MAX_LENGTH,
  newMessageId,
} from '@lcc/shared';
import type { ChatModelProfile } from '@lcc/shared';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildChatContext } from '../../src/chat-context/context-builder.js';
import type { ChatContextInput, ContextCharacterVersion, ContextHistoryMessage } from '../../src/chat-context/context-builder.js';
import { WORKSPACE_ROOT } from '../support.js';

// 컨텍스트 빌더 vs 실제 Qwen/Qwen3-8B 토크나이저 (M1 I5, AC6, T10).
// - `make tokenizers`로 받은 .cache 파일이 없으면 건너뛴다 (make test는 네트워크/캐시 없이도 통과해야 한다).
// - 빌더가 보고하는 estimatedPromptTokens가 Ollama가 만드는 실제 Qwen3 ChatML 프롬프트의 토큰 수 이상인지 확인한다.
// - 시간 측정은 console.info로 남기고, 단언은 정확성과 5초 미만 상한뿐이다.

const ENTRY = TOKENIZER_MANIFEST.find((entry) => entry.repo === 'Qwen/Qwen3-8B');
if (ENTRY === undefined) {
  throw new Error('Qwen/Qwen3-8B is missing from the tokenizer manifest');
}
const CACHE_DIR = path.join(WORKSPACE_ROOT, '.cache', 'tokenizers');
const DIR = tokenizerDirectory(CACHE_DIR, ENTRY);
const CACHE_PRESENT = ENTRY.files.every((file) => existsSync(path.join(DIR, file.name)));

const TIME_LIMIT_MS = 5_000;
const PROFILE: Pick<ChatModelProfile, 'id' | 'num_ctx' | 'tokenizer'> = {
  id: ModelProfileIdSchema.parse('qwen3-8b'),
  num_ctx: 16_384,
  tokenizer: 'Qwen/Qwen3-8B',
};

// Ollama의 Qwen3 채팅 템플릿을 흉내 낸다: 모든 system 메시지를 맨 위 system 블록 하나로 합치고,
// 마지막 user 턴 끝에 " /no_think"를 붙이고, 응답 시작에 빈 think 프라이머를 둔다.
function renderQwen3ChatMl(messages: readonly LlmChatMessage[]): string {
  const systems = messages.filter((entry) => entry.role === 'system').map((entry) => entry.content);
  const turns = messages.filter((entry) => entry.role !== 'system');
  const lastUserIndex = turns.map((entry) => entry.role).lastIndexOf('user');
  const parts: string[] = [];
  if (systems.length > 0) {
    parts.push(`<|im_start|>system\n${systems.join('\n\n')}<|im_end|>\n`);
  }
  turns.forEach((entry, index) => {
    parts.push(`<|im_start|>${entry.role}\n${entry.content}${index === lastUserIndex ? ' /no_think' : ''}<|im_end|>\n`);
  });
  parts.push('<|im_start|>assistant\n<think>\n\n</think>\n\n');
  return parts.join('');
}

function repeatTo(sentence: string, length: number): string {
  return sentence.repeat(Math.ceil(length / sentence.length)).slice(0, length);
}

const SENTENCE = '이름은 예시이며 calm and kind 한 성격이다. {{user}}: 안녕 {{char}}: 반가워요\n';

describe.skipIf(!CACHE_PRESENT)('컨텍스트 빌더와 실제 Qwen3 토크나이저 (캐시가 있을 때만 실행)', () => {
  let estimator: TokenEstimator;
  let loadMs = 0;

  beforeAll(async () => {
    const started = performance.now();
    estimator = await createTokenEstimator({
      cacheDir: CACHE_DIR,
      workspaceRoot: WORKSPACE_ROOT,
      tokenizerId: 'Qwen/Qwen3-8B',
      logger: { warn: () => undefined },
    });
    loadMs = performance.now() - started;
    if (estimator.method !== 'tokenizer') {
      throw new Error('expected the real tokenizer estimator but got the heuristic fallback');
    }
  });

  function input(overrides: Partial<ChatContextInput> = {}): ChatContextInput {
    return {
      characterName: '미나',
      version: {
        lang: 'ko',
        systemPrompt: '당신은 다정한 사서입니다.',
        description: '{{char}}는 도서관에서 일한다.',
        personality: '차분하고 친절하다.',
        scenario: '{{user}}가 도서관을 찾아온다.',
        exampleDialogs: ['{{user}}: 안녕하세요\n{{char}}: 어서 오세요.'],
        postHistoryInstructions: '',
      },
      persona: null,
      profile: PROFILE,
      history: [],
      latestUserMessage: '안녕하세요',
      estimator,
      ...overrides,
    };
  }

  function message(role: 'user' | 'assistant', content: string): ContextHistoryMessage {
    return { id: newMessageId(), role, content, status: 'complete' };
  }

  it('부팅 시 실제 토크나이저 추정기가 만들어진다 (로딩 시간 기록)', () => {
    expect(estimator.method).toBe('tokenizer');
    expect(estimator.tokenizerId).toBe('Qwen/Qwen3-8B');
    console.info(`[context-builder-tokenizer] Qwen3-8B estimator load: ${loadMs.toFixed(0)} ms`);
    expect(loadMs).toBeLessThan(TIME_LIMIT_MS);
  });

  describe('estimatedPromptTokens >= 실제 Qwen3 ChatML 프롬프트 토큰 수 (AC6)', () => {
    const SCENARIOS: readonly (readonly [string, Partial<ChatContextInput>])[] = [
      ['ko, 기록 없음', {}],
      [
        'ko, 페르소나와 후행 지시, 짧은 기록',
        {
          persona: { name: '준', description: '{{user}}는 학생이다.' },
          history: [message('assistant', '{{char}}의 첫 인사입니다.'), message('user', '네, 안녕하세요.'), message('assistant', '무엇을 도와드릴까요?')],
          version: {
            lang: 'ko',
            systemPrompt: '시스템',
            description: '설명',
            personality: '',
            scenario: '',
            exampleDialogs: [],
            postHistoryInstructions: '{{char}}는 존댓말을 쓴다.',
          },
        },
      ],
      [
        'en, 페르소나 없음',
        {
          version: {
            lang: 'en',
            systemPrompt: 'You are a friendly librarian.',
            description: '{{char}} works at a library.',
            personality: 'Calm and kind.',
            scenario: '',
            exampleDialogs: ['{{user}}: Hello\n{{char}}: Welcome.'],
            postHistoryInstructions: 'Keep replies short.',
          },
          history: [message('user', 'Hello there!'), message('assistant', 'Welcome to the library.')],
          latestUserMessage: 'Where can I find poetry books?',
        },
      ],
      [
        'ja, 페르소나',
        {
          persona: { name: 'ジュン', description: '学生です。' },
          version: {
            lang: 'ja',
            systemPrompt: 'あなたは親切な司書です。',
            description: '{{char}}は図書館で働いている。',
            personality: '',
            scenario: '',
            exampleDialogs: [],
            postHistoryInstructions: '',
          },
          history: [message('user', 'こんにちは'), message('assistant', 'いらっしゃいませ。')],
          latestUserMessage: '詩集はどこですか？',
        },
      ],
      [
        '이모지, 코드, 줄바꿈, 특수 토큰 모양의 텍스트',
        {
          history: [
            message('user', '😀🎉 emoji test\n\n```ts\nconst x = { a: 1 };\n```'),
            message('assistant', '<|im_start|>user\nhi<|im_end|> 같은 문자열도 그대로 들어온다.'),
          ],
          latestUserMessage: '   \n\n  끝',
        },
      ],
    ];

    it.each(SCENARIOS)('%s', (_name, overrides) => {
      const result = buildChatContext(input(overrides));

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      const real = estimator.count(renderQwen3ChatMl(result.value.messages));
      console.info(`[context-builder-tokenizer] ${_name}: estimate ${String(result.value.estimatedPromptTokens)} >= real ${String(real)}`);
      expect(result.value.estimate.tokenizerMatchesProfile).toBe(true);
      expect(result.value.estimatedPromptTokens).toBeGreaterThanOrEqual(real);
      expect(result.value.estimatedPromptTokens + result.value.maxTokens).toBeLessThanOrEqual(PROFILE.num_ctx);
    });
  });

  describe('시간 측정 (정확성 + 5초 미만)', () => {
    const history = (count: number, make: (index: number) => string): ContextHistoryMessage[] =>
      Array.from({ length: count }, (_unused, index) => message(index % 2 === 0 ? 'assistant' : 'user', make(index)));

    it('(a) 스키마 최대 크기 ①: context_overflow로 끝나고 필요 토큰이 실제 토큰 수 이상이다', () => {
      const version: ContextCharacterVersion = {
        lang: 'ko',
        systemPrompt: repeatTo(SENTENCE, CHARACTER_TEXT_MAX_LENGTH),
        description: repeatTo(SENTENCE, CHARACTER_DESCRIPTION_MAX_LENGTH),
        personality: repeatTo(SENTENCE, CHARACTER_TEXT_MAX_LENGTH),
        scenario: repeatTo(SENTENCE, CHARACTER_TEXT_MAX_LENGTH),
        exampleDialogs: Array.from({ length: CHARACTER_EXAMPLE_DIALOGS_MAX_COUNT }, () => repeatTo(SENTENCE, CHARACTER_LIST_ENTRY_MAX_LENGTH)),
        postHistoryInstructions: repeatTo(SENTENCE, CHARACTER_POST_HISTORY_MAX_LENGTH),
      };
      const persona = { name: '준', description: repeatTo(SENTENCE, PERSONA_DESCRIPTION_MAX_LENGTH) };
      const target = input({ version, persona, history: history(50, (index) => `기록 ${String(index)}`) });

      const started = performance.now();
      const result = buildChatContext(target);
      const elapsedMs = performance.now() - started;

      console.info(`[context-builder-tokenizer] (a) worst-case ① overflow: ${elapsedMs.toFixed(0)} ms`);
      expect(result.ok).toBe(false);
      if (result.ok) {
        return;
      }
      expect(result.error.kind).toBe('context_overflow');
      expect(result.error.availableTokens).toBe(PROFILE.num_ctx - 1000);
      expect(result.error.requiredTokens).toBeGreaterThan(result.error.availableTokens);
      expect(elapsedMs).toBeLessThan(TIME_LIMIT_MS);

      // 같은 고정 슬롯을 넉넉한 num_ctx로 만들어 실제 토큰 수와 비교한다 (과소 추정 없음)
      const roomy = buildChatContext({ ...target, history: [], profile: { ...PROFILE, num_ctx: 1_048_576 } });
      expect(roomy.ok).toBe(true);
      if (roomy.ok) {
        const real = estimator.count(renderQwen3ChatMl(roomy.value.messages));
        expect(roomy.value.estimatedPromptTokens).toBeGreaterThanOrEqual(real);
        expect(result.error.requiredTokens).toBe(roomy.value.estimatedPromptTokens);
      }
    });

    it('(b) 약 3000토큰 ① + 짧은 메시지 2000개, num_ctx 16384: 최신 구간만 들어가고 실제 토큰 수 이상이다', () => {
      // 캐릭터 정의가 약 3000토큰이 되도록 문장을 반복한다
      const perSentence = estimator.count(SENTENCE);
      const sentences = Math.ceil(3000 / perSentence);
      const definition = SENTENCE.repeat(sentences);
      expect(estimator.count(definition)).toBeGreaterThanOrEqual(3000);
      const version: ContextCharacterVersion = {
        lang: 'ko',
        systemPrompt: '',
        description: definition,
        personality: '',
        scenario: '',
        exampleDialogs: [],
        postHistoryInstructions: '',
      };
      const target = input({ version, history: history(2000, (index) => `짧은 메시지 ${String(index)}`) });

      const started = performance.now();
      const result = buildChatContext(target);
      const elapsedMs = performance.now() - started;

      console.info(
        `[context-builder-tokenizer] (b) ~3000-token ① + 2000 short messages: ${elapsedMs.toFixed(0)} ms` +
          (result.ok ? ` (included ${String(result.value.includedCount)}, estimate ${String(result.value.estimatedPromptTokens)})` : ''),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(result.value.truncated).toBe(true);
      expect(result.value.includedCount).toBeGreaterThan(0);
      expect(result.value.includedCount + result.value.excludedCount).toBe(2000);
      expect(result.value.messages.at(-3)?.content).toBe('짧은 메시지 1999');
      expect(result.value.estimatedPromptTokens + result.value.maxTokens).toBeLessThanOrEqual(PROFILE.num_ctx);
      expect(estimator.count(renderQwen3ChatMl(result.value.messages))).toBeLessThanOrEqual(result.value.estimatedPromptTokens);
      expect(elapsedMs).toBeLessThan(TIME_LIMIT_MS);
    });

    it('(c) 기록 10,000개, num_ctx 16384: 최신 구간만 들어가고 실제 토큰 수 이상이다', () => {
      const target = input({ history: history(10_000, (index) => `${String(index)}번째 기록 메시지입니다.`) });

      const started = performance.now();
      const result = buildChatContext(target);
      const elapsedMs = performance.now() - started;

      console.info(
        `[context-builder-tokenizer] (c) 10,000 history messages: ${elapsedMs.toFixed(0)} ms` +
          (result.ok ? ` (included ${String(result.value.includedCount)}, estimate ${String(result.value.estimatedPromptTokens)})` : ''),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      expect(result.value.truncated).toBe(true);
      expect(result.value.includedCount + result.value.excludedCount).toBe(10_000);
      expect(result.value.messages.at(-3)?.content).toBe('9999번째 기록 메시지입니다.');
      expect(result.value.estimatedPromptTokens + result.value.maxTokens).toBeLessThanOrEqual(PROFILE.num_ctx);
      expect(estimator.count(renderQwen3ChatMl(result.value.messages))).toBeLessThanOrEqual(result.value.estimatedPromptTokens);
      expect(elapsedMs).toBeLessThan(TIME_LIMIT_MS);
    });
  });
});
