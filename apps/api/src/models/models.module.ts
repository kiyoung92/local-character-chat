import { Module } from '@nestjs/common';

import { OllamaModule } from '../infra/ollama.module.js';
import { ModelsController } from './models.controller.js';
import { ModelsService } from './models.service.js';

// OllamaModule은 정적 모듈이라 HealthModule과 같은 Ollama 클라이언트 인스턴스를 쓴다
@Module({
  imports: [OllamaModule],
  controllers: [ModelsController],
  providers: [ModelsService],
})
export class ModelsModule {}
