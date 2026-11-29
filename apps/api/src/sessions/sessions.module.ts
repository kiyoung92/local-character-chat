import { Module } from '@nestjs/common';
import { createSessionRepository } from '@lcc/db';
import type { DbClient, SessionRepository } from '@lcc/db';

import { CurrentUserModule } from '../infra/current-user.module.js';
import { DB_CLIENT, DatabaseModule } from '../infra/database.module.js';
import { SessionsController } from './sessions.controller.js';
import { SESSION_REPOSITORY, SessionsService } from './sessions.service.js';

// 세션 생성/수정은 Ollama에 의존하지 않는다 (OllamaModule을 가져오지 않는다)
@Module({
  imports: [DatabaseModule, CurrentUserModule],
  controllers: [SessionsController],
  providers: [
    {
      provide: SESSION_REPOSITORY,
      inject: [DB_CLIENT],
      useFactory: (client: DbClient): SessionRepository => createSessionRepository(client.db),
    },
    SessionsService,
  ],
})
export class SessionsModule {}
