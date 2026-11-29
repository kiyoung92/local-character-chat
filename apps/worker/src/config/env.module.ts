import { Global, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import type { DesiredTopic, ServerEnv } from '@lcc/adapters';
import type { ModelsConfig } from '@lcc/shared';
import type { Logger } from 'pino';

// 부팅 시 검증을 마친 설정 값을 DI 토큰으로 제공한다

export const SERVER_ENV = Symbol('SERVER_ENV');
export const MODELS_CONFIG = Symbol('MODELS_CONFIG');
// config/topics.yaml을 확장한 토픽 목록 (28개)
export const DESIRED_TOPICS = Symbol('DESIRED_TOPICS');
export const ROOT_LOGGER = Symbol('ROOT_LOGGER');

export interface WorkerRuntimeConfig {
  readonly env: ServerEnv;
  readonly models: ModelsConfig;
  readonly topics: readonly DesiredTopic[];
  readonly logger: Logger;
}

@Global()
@Module({})
export class EnvModule {
  static forRoot(config: WorkerRuntimeConfig): DynamicModule {
    return {
      module: EnvModule,
      providers: [
        { provide: SERVER_ENV, useValue: config.env },
        { provide: MODELS_CONFIG, useValue: config.models },
        { provide: DESIRED_TOPICS, useValue: config.topics },
        { provide: ROOT_LOGGER, useValue: config.logger },
      ],
      exports: [SERVER_ENV, MODELS_CONFIG, DESIRED_TOPICS, ROOT_LOGGER],
    };
  }
}
