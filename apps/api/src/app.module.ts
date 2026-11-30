import { Module } from '@nestjs/common';
import type { DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';

import { CharactersModule } from './characters/characters.module.js';
import { ChatModule } from './chat/chat.module.js';
import { ApiExceptionFilter } from './common/api-exception.filter.js';
import { sanitizeRequestLog } from './common/host-allowlist.js';
import { redactRequestLogHeaders } from './common/request-log.js';
import { ZodResponseInterceptor } from './common/zod-response.interceptor.js';
import { EnvModule } from './config/env.module.js';
import type { ApiRuntimeConfig } from './config/env.module.js';
import { HealthModule } from './health/health.module.js';
import { ModelsModule } from './models/models.module.js';
import { PersonasModule } from './personas/personas.module.js';
import { SessionsModule } from './sessions/sessions.module.js';

const HEALTH_PATH = '/api/health';

@Module({})
export class AppModule {
  static forRoot(config: ApiRuntimeConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [
        EnvModule.forRoot(config),
        LoggerModule.forRoot({
          pinoHttp: {
            logger: config.logger,
            // 요청 로그의 Host 헤더는 정리된 값만 남기고 (DNS rebinding 시도 등 임의 값), Idempotency-Key 값은 가린다
            serializers: { req: (serialized: unknown): unknown => sanitizeRequestLog(redactRequestLogHeaders(serialized)) },
            // 헬스 폴링(10초 주기)은 성공 시 debug로 낮춘다
            customLogLevel: (req, res, error) => {
              if (error !== undefined || res.statusCode >= 500) {
                return 'error';
              }
              if (res.statusCode >= 400) {
                return 'warn';
              }
              return req.url?.startsWith(HEALTH_PATH) === true ? 'debug' : 'info';
            },
          },
        }),
        HealthModule,
        PersonasModule,
        CharactersModule,
        SessionsModule,
        ChatModule,
        ModelsModule,
      ],
      providers: [
        { provide: APP_FILTER, useClass: ApiExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: ZodResponseInterceptor },
      ],
    };
  }
}
