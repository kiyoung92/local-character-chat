import { Module } from '@nestjs/common';
import { createPersonaRepository } from '@lcc/db';
import type { DbClient, PersonaRepository } from '@lcc/db';

import { CurrentUserModule } from '../infra/current-user.module.js';
import { DB_CLIENT, DatabaseModule } from '../infra/database.module.js';
import { PersonasController } from './personas.controller.js';
import { PERSONA_REPOSITORY, PersonasService } from './personas.service.js';

// DatabaseModule은 HealthModule과 같은 정적 모듈이라 pg 풀은 앱 전체에서 하나만 만들어진다
@Module({
  imports: [DatabaseModule, CurrentUserModule],
  controllers: [PersonasController],
  providers: [
    {
      provide: PERSONA_REPOSITORY,
      inject: [DB_CLIENT],
      useFactory: (client: DbClient): PersonaRepository => createPersonaRepository(client.db),
    },
    PersonasService,
  ],
})
export class PersonasModule {}
