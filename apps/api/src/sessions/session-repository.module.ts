import { Module } from '@nestjs/common';
import { createSessionRepository } from '@lcc/db';
import type { DbClient, SessionRepository } from '@lcc/db';

import { DB_CLIENT, DatabaseModule } from '../infra/database.module.js';
import { SESSION_REPOSITORY } from './sessions.service.js';

// SESSION_REPOSITORY 제공 (SessionsModule과 ChatModule이 같은 인스턴스를 쓴다: 테스트 override 한 번으로 둘 다 바뀐다)
@Module({
  imports: [DatabaseModule],
  providers: [
    {
      provide: SESSION_REPOSITORY,
      inject: [DB_CLIENT],
      useFactory: (client: DbClient): SessionRepository => createSessionRepository(client.db),
    },
  ],
  exports: [SESSION_REPOSITORY],
})
export class SessionRepositoryModule {}
