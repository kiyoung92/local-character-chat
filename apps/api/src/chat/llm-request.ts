import type { LlmChatRequest } from '@lcc/core';
import type { ChatModelProfile } from '@lcc/shared';

import type { ChatContext } from '../chat-context/context-builder.js';

// 모델 프로필(snake_case 옵션) + 컨텍스트 → LlmChatRequest(camelCase).
// num_ctx는 프로필 값(= context.numCtx), 최대 생성 토큰은 빌더의 출력 예약(context.maxTokens)이다.
// think는 프로필에 지정된 경우에만 넣는다 (사고 모드를 지원하지 않는 모델에는 보내지 않는다).
export function toLlmChatRequest(profile: ChatModelProfile, context: ChatContext): LlmChatRequest {
  const { options } = profile;
  return {
    profileId: profile.id,
    model: profile.model,
    messages: context.messages,
    numCtx: context.numCtx,
    options: {
      ...(options.think === undefined ? {} : { think: options.think }),
      temperature: options.temperature,
      topP: options.top_p,
      topK: options.top_k,
      repeatPenalty: options.repeat_penalty,
      maxTokens: context.maxTokens,
    },
  };
}
