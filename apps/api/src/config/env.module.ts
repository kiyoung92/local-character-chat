import { Global, Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import type { ServerEnv } from '@lcc/adapters';
import type { ModelsConfig } from '@lcc/shared';
import type { Logger } from 'pino';

// 부팅 시 검증을 마친 설정 값을 DI 토큰으로 제공한다 (모듈 안에서 env를 다시 읽지 않는다)

export const SERVER_ENV = Symbol('SERVER_ENV');
export const MODELS_CONFIG = Symbol('MODELS_CONFIG');
export const ROOT_LOGGER = Symbol('ROOT_LOGGER');

export interface ApiRuntimeConfig {
  readonly env: ServerEnv;
  readonly models: ModelsConfig;
  readonly logger: Logger;
}

@Global()
@Module({})
export class EnvModule {
  static forRoot(config: ApiRuntimeConfig): DynamicModule {
    return {
      module: EnvModule,
      providers: [
        { provide: SERVER_ENV, useValue: config.env },
        { provide: MODELS_CONFIG, useValue: config.models },
        { provide: ROOT_LOGGER, useValue: config.logger },
      ],
      exports: [SERVER_ENV, MODELS_CONFIG, ROOT_LOGGER],
    };
  }
}
