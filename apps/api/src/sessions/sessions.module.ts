import { Module } from '@nestjs/common';

import { CurrentUserModule } from '../infra/current-user.module.js';
import { SessionRepositoryModule } from './session-repository.module.js';
import { SessionsController } from './sessions.controller.js';
import { SessionsService } from './sessions.service.js';

// 세션 생성/수정은 Ollama에 의존하지 않는다 (OllamaModule을 가져오지 않는다)
@Module({
  imports: [SessionRepositoryModule, CurrentUserModule],
  controllers: [SessionsController],
  providers: [SessionsService],
})
export class SessionsModule {}
