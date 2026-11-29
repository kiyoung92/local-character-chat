import { Module } from '@nestjs/common';

import { DatabaseModule } from '../infra/database.module.js';
import { KafkaModule } from '../infra/kafka.module.js';
import { OllamaModule } from '../infra/ollama.module.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';
import {
  IMAGE_GENERATOR_STATUS,
  KAFKA_PROBE,
  OLLAMA_PROBE,
  POSTGRES_PROBE,
  RERANKER_STATUS,
} from './probes/component-probe.js';
import { ImageGeneratorStatus } from './probes/image-generator.status.js';
import { KafkaProbe } from './probes/kafka.probe.js';
import { OllamaProbe } from './probes/ollama.probe.js';
import { PostgresProbe } from './probes/postgres.probe.js';
import { RerankerStatus } from './probes/reranker.status.js';

@Module({
  imports: [DatabaseModule, KafkaModule, OllamaModule],
  controllers: [HealthController],
  providers: [
    HealthService,
    { provide: POSTGRES_PROBE, useClass: PostgresProbe },
    { provide: KAFKA_PROBE, useClass: KafkaProbe },
    { provide: OLLAMA_PROBE, useClass: OllamaProbe },
    { provide: RERANKER_STATUS, useClass: RerankerStatus },
    { provide: IMAGE_GENERATOR_STATUS, useClass: ImageGeneratorStatus },
  ],
})
export class HealthModule {}
