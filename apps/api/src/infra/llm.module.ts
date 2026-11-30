import { Module } from '@nestjs/common';
import { OllamaHttpClient, OllamaLlmProvider } from '@lcc/adapters';
import type { LlmProvider } from '@lcc/core';

import { OLLAMA_HTTP_CLIENT, OllamaModule } from './ollama.module.js';

// LlmProvider 포트 (Ollama /api/chat 스트리밍). 테스트는 이 토큰을 FakeLlmProvider로 바꾼다.
export const LLM_PROVIDER = Symbol('LLM_PROVIDER');

@Module({
  imports: [OllamaModule],
  providers: [
    {
      provide: LLM_PROVIDER,
      inject: [OLLAMA_HTTP_CLIENT],
      useFactory: (client: OllamaHttpClient): LlmProvider => new OllamaLlmProvider(client),
    },
  ],
  exports: [LLM_PROVIDER],
})
export class LlmModule {}
