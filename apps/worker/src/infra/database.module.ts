import { Module } from '@nestjs/common';
import type { ServerEnv } from '@lcc/adapters';
import { createDbClient } from '@lcc/db';
import type { DbClient } from '@lcc/db';
import type { Logger } from 'pino';

import { ROOT_LOGGER, SERVER_ENV } from '../config/env.module.js';

export const DB_CLIENT = Symbol('DB_CLIENT');

// pg 풀 제공. 풀 종료는 WorkerLifecycleService가 종료 순서에 맞춰 수행한다.
@Module({
  providers: [
    {
      provide: DB_CLIENT,
      inject: [SERVER_ENV, ROOT_LOGGER],
      useFactory: (env: ServerEnv, logger: Logger): DbClient =>
        createDbClient(env.databaseUrl, {
          applicationName: 'lcc-worker',
          // Postgres 재시작 시 유휴 연결 오류로 프로세스가 죽지 않게 한다 (메시지만 기록, DSN 미포함)
          onPoolError: (error) => {
            logger.warn({ component: 'postgres', error: error.message }, 'postgres pool error');
          },
        }),
    },
  ],
  exports: [DB_CLIENT],
})
export class DatabaseModule {}
