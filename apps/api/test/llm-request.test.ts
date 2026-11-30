import { selectableChatProfile } from '@lcc/adapters';
import { ModelProfileIdSchema, newMessageId } from '@lcc/shared';
import type { ChatModelProfile } from '@lcc/shared';
import { beforeAll, describe, expect, it } from 'vitest';

import { buildChatContext } from '../src/chat-context/context-builder.js';
import type { ChatContext } from '../src/chat-context/context-builder.js';
import { toLlmChatRequest } from '../src/chat/llm-request.js';
import { loadRealModels } from './support.js';

// 모델 프로필 + 컨텍스트 → LlmChatRequest (AC9). 실제 config/models.yaml 프로필을 쓴다

let qwen: ChatModelProfile;
let mistral: ChatModelProfile;

beforeAll(async () => {
  const models = await loadRealModels();
  const qwenProfile = selectableChatProfile(models, ModelProfileIdSchema.parse('qwen3-8b'), 'chat');
  const mistralProfile = selectableChatProfile(models, ModelProfileIdSchema.parse('mistral-nemo-12b'), 'chat');
  if (qwenProfile === undefined || mistralProfile === undefined) {
    throw new Error('expected chat profiles in config/models.yaml');
  }
  qwen = qwenProfile;
  mistral = mistralProfile;
});

function contextFor(profile: ChatModelProfile): ChatContext {
  const result = buildChatContext({
    characterName: '예시 캐릭터',
    version: { lang: 'ko', systemPrompt: '시스템', description: '설명', personality: '', scenario: '', exampleDialogs: [], postHistoryInstructions: '' },
    persona: null,
    profile,
    history: [{ id: newMessageId(), role: 'assistant', content: '인사', status: 'complete' }],
    latestUserMessage: '안녕',
    estimator: { method: 'heuristic', tokenizerId: null, count: (text) => text.length },
  });
  if (!result.ok) {
    throw new Error('context build failed');
  }
  return result.value;
}

describe('toLlmChatRequest', () => {
  it('qwen3-8b: 모델 태그, 메시지, num_ctx 16384, 최대 토큰 1000, think:false와 샘플링 옵션 (camelCase)', () => {
    const context = contextFor(qwen);

    const request = toLlmChatRequest(qwen, context);

    expect(request).toEqual({
      profileId: 'qwen3-8b',
      model: qwen.model,
      messages: context.messages,
      numCtx: 16_384,
      options: { think: false, temperature: 0.8, topP: 0.9, topK: 20, repeatPenalty: 1.05, maxTokens: 1000 },
    });
    expect(request.messages).toBe(context.messages);
  });

  it('프로필에 think가 없으면 think 키를 보내지 않는다 (사고 모드를 모르는 모델)', () => {
    const request = toLlmChatRequest(mistral, contextFor(mistral));

    expect('think' in request.options).toBe(false);
    expect(request.numCtx).toBe(mistral.num_ctx);
    expect(request.options).toMatchObject({ temperature: mistral.options.temperature, topP: mistral.options.top_p, topK: mistral.options.top_k });
  });

  it('numCtx는 프로필의 num_ctx이고 요청에 jsonSchema/seed는 없다', () => {
    const request = toLlmChatRequest(qwen, contextFor(qwen));

    expect(request.numCtx).toBe(qwen.num_ctx);
    expect('jsonSchema' in request).toBe(false);
    expect('seed' in request.options).toBe(false);
  });

  it('메시지 순서: system 머리말로 시작해 마지막은 최신 사용자 메시지다', () => {
    const request = toLlmChatRequest(qwen, contextFor(qwen));

    expect(request.messages[0]?.role).toBe('system');
    expect(request.messages.at(-1)).toEqual({ role: 'user', content: '안녕' });
  });
});
