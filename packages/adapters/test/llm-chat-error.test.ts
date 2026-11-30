import { describe, expect, it } from 'vitest';

import { LlmChatError, llmChatFailureOf } from '../src/index.js';
import type { LlmChatFailure } from '@lcc/core';

// LlmChatError: 분류만 담은 고정 문구 (제공자 응답 본문·모델 이름을 메시지에 넣지 않는다)

describe('LlmChatError', () => {
  const CASES: readonly (readonly [LlmChatFailure, string])[] = [
    [{ kind: 'connection' }, 'cannot connect to ollama'],
    [{ kind: 'model_not_installed', model: 'example-model:1b' }, 'ollama model is not installed'],
    [{ kind: 'http_status', status: 503 }, 'ollama /api/chat responded with HTTP 503'],
    [{ kind: 'invalid_response' }, 'ollama /api/chat returned an unexpected stream'],
    [{ kind: 'stream_error' }, 'ollama stream reported an error'],
  ];

  for (const [failure, message] of CASES) {
    it(`${failure.kind}: 고정 메시지와 failure 속성`, () => {
      const error = new LlmChatError(failure);

      expect(error).toBeInstanceOf(Error);
      expect(error.name).toBe('LlmChatError');
      expect(error.message).toBe(message);
      expect(error.failure).toEqual(failure);
    });
  }

  it('llmChatFailureOf는 LlmChatError만 failure를 꺼내고 그 밖은 undefined다', () => {
    expect(llmChatFailureOf(new LlmChatError({ kind: 'connection' }))).toEqual({ kind: 'connection' });
    expect(llmChatFailureOf(new Error('x'))).toBeUndefined();
    expect(llmChatFailureOf({ failure: { kind: 'connection' } })).toBeUndefined();
    expect(llmChatFailureOf(undefined)).toBeUndefined();
    expect(llmChatFailureOf('connection')).toBeUndefined();
  });
});
