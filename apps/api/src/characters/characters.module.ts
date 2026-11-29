import { Module } from '@nestjs/common';
import { createCharacterRepository } from '@lcc/db';
import type { CharacterRepository, DbClient } from '@lcc/db';

import { CurrentUserModule } from '../infra/current-user.module.js';
import { DB_CLIENT, DatabaseModule } from '../infra/database.module.js';
import { TokenEstimatorModule } from '../tokenizer/token-estimator.module.js';
import { CharactersController } from './characters.controller.js';
import { CHARACTER_REPOSITORY, CharactersService } from './characters.service.js';

// DatabaseModule은 정적 모듈이라 pg 풀은 앱 전체에서 하나만 만들어진다
@Module({
  imports: [DatabaseModule, CurrentUserModule, TokenEstimatorModule],
  controllers: [CharactersController],
  providers: [
    {
      provide: CHARACTER_REPOSITORY,
      inject: [DB_CLIENT],
      useFactory: (client: DbClient): CharacterRepository => createCharacterRepository(client.db),
    },
    CharactersService,
  ],
})
export class CharactersModule {}
