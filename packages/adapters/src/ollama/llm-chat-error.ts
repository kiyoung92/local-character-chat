import type { LlmChatFailure } from '@lcc/core';
import { assertNever } from '@lcc/shared';

// LlmProvider.chat 실패를 나타내는 Error. @lcc/core는 타입만 내보내므로 런타임 클래스는 어댑터에 둔다.
// 메시지는 분류만 담은 고정 문구이며 제공자 응답 본문이나 프롬프트 내용을 넣지 않는다.
export class LlmChatError extends Error {
  override readonly name = 'LlmChatError';

  constructor(readonly failure: LlmChatFailure) {
    super(llmChatFailureMessage(failure));
  }
}

function llmChatFailureMessage(failure: LlmChatFailure): string {
  switch (failure.kind) {
    case 'connection':
      return 'cannot connect to ollama';
    case 'model_not_installed':
      return 'ollama model is not installed';
    case 'http_status':
      return `ollama /api/chat responded with HTTP ${String(failure.status)}`;
    case 'invalid_response':
      return 'ollama /api/chat returned an unexpected stream';
    case 'stream_error':
      return 'ollama stream reported an error';
    default:
      return assertNever(failure);
  }
}

// unknown 오류에서 LlmChatFailure를 꺼낸다 (LlmChatError가 아니면 undefined)
export function llmChatFailureOf(error: unknown): LlmChatFailure | undefined {
  return error instanceof LlmChatError ? error.failure : undefined;
}
