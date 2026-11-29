import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';

import { EnvModule } from './config/env.module.js';
import type { WorkerRuntimeConfig } from './config/env.module.js';
import { DatabaseModule } from './infra/database.module.js';
import { KafkaModule } from './infra/kafka.module.js';
import { WorkerLifecycleService } from './lifecycle/worker-lifecycle.service.js';

@Module({})
export class WorkerModule {
  static forRoot(config: WorkerRuntimeConfig): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        EnvModule.forRoot(config),
        // Nest 내부 로그도 같은 pino 로거로 보낸다 (HTTP 미들웨어는 쓰지 않는다)
        LoggerModule.forRoot({ pinoHttp: { logger: config.logger } }),
        DatabaseModule,
        KafkaModule,
      ],
      providers: [WorkerLifecycleService],
    };
  }
}
