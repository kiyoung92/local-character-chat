import { Inject, Injectable, Logger, Module } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import type { ServerEnv } from '@lcc/adapters';
import { createDbClient } from '@lcc/db';
import type { DbClient } from '@lcc/db';

import { SERVER_ENV } from '../config/env.module.js';

export const DB_CLIENT = Symbol('DB_CLIENT');

// 앱 종료 시 pg 풀을 닫는다
@Injectable()
export class DatabaseShutdown implements OnApplicationShutdown {
  constructor(@Inject(DB_CLIENT) private readonly client: DbClient) {}

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}

@Module({
  providers: [
    {
      provide: DB_CLIENT,
      inject: [SERVER_ENV],
      useFactory: (env: ServerEnv): DbClient => {
        const logger = new Logger('Postgres');
        // Postgres 재시작 시 유휴 연결 오류로 프로세스가 죽지 않게 한다 (메시지만 기록, DSN 미포함)
        return createDbClient(env.databaseUrl, {
          applicationName: 'lcc-api',
          onPoolError: (error) => {
            logger.warn({ error: error.message }, 'postgres pool error');
          },
        });
      },
    },
    DatabaseShutdown,
  ],
  exports: [DB_CLIENT],
})
export class DatabaseModule {}
