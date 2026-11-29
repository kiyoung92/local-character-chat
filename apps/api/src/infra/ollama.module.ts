import { Module } from '@nestjs/common';
import { OllamaHttpClient } from '@lcc/adapters';
import type { ServerEnv } from '@lcc/adapters';

import { SERVER_ENV } from '../config/env.module.js';

export const OLLAMA_HTTP_CLIENT = Symbol('OLLAMA_HTTP_CLIENT');

// Ollama HTTP 클라이언트 (상태 확인용 /api/version, /api/tags). 정적 모듈이라 HealthModule과 ModelsModule이
// 같은 인스턴스를 쓴다. 요청마다 AbortSignal로 제한 시간을 거는 것은 사용하는 쪽의 책임이다.
@Module({
  providers: [
    {
      provide: OLLAMA_HTTP_CLIENT,
      inject: [SERVER_ENV],
      useFactory: (env: ServerEnv): OllamaHttpClient => new OllamaHttpClient(env.ollamaBaseUrl),
    },
  ],
  exports: [OLLAMA_HTTP_CLIENT],
})
export class OllamaModule {}
