import { Module } from '@nestjs/common';
import { createChatRepository } from '@lcc/db';
import type { ChatRepository, DbClient } from '@lcc/db';

import { CurrentUserModule } from '../infra/current-user.module.js';
import { DB_CLIENT, DatabaseModule } from '../infra/database.module.js';
import { LlmModule } from '../infra/llm.module.js';
import { SessionRepositoryModule } from '../sessions/session-repository.module.js';
import { TokenEstimatorModule } from '../tokenizer/token-estimator.module.js';
import { ChatController } from './chat.controller.js';
import { ChatService } from './chat.service.js';
import { CHAT_REPOSITORY } from './chat.tokens.js';
import { GenerationRegistry } from './generation-registry.js';
import { GenerationRunner } from './generation-runner.js';
import { GenerationStreams } from './generation-streams.js';
import { InMemoryGenerationBuffer } from './in-memory-generation-buffer.js';

// 채팅 전송·생성·스트림. 버퍼와 레지스트리는 프로세스 메모리에 있다 (단일 api 인스턴스 전제).
// 테스트 대체 지점: LLM_PROVIDER, CHAT_REPOSITORY, SESSION_REPOSITORY
@Module({
  imports: [DatabaseModule, CurrentUserModule, TokenEstimatorModule, SessionRepositoryModule, LlmModule],
  controllers: [ChatController],
  providers: [
    {
      provide: CHAT_REPOSITORY,
      inject: [DB_CLIENT],
      useFactory: (client: DbClient): ChatRepository => createChatRepository(client.db),
    },
    // 생성자 인자(보관 시간)를 DI로 풀지 않도록 팩토리로 만든다
    { provide: InMemoryGenerationBuffer, useFactory: (): InMemoryGenerationBuffer => new InMemoryGenerationBuffer() },
    GenerationRegistry,
    GenerationStreams,
    GenerationRunner,
    ChatService,
  ],
})
export class ChatModule {}
