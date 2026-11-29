import { Inject, Injectable } from '@nestjs/common';
import type { DbClient } from '@lcc/db';
import type { ServerEnv } from '@lcc/adapters';
import { withTimeout } from '@lcc/adapters';
import type { ComponentHealth } from '@lcc/shared';

import { SERVER_ENV } from '../../config/env.module.js';
import { DB_CLIENT } from '../../infra/database.module.js';
import type { ComponentProbe } from './component-probe.js';
import { classifyError, down, elapsedSince } from './component-probe.js';

// Postgres: 풀에서 SELECT 1
@Injectable()
export class PostgresProbe implements ComponentProbe {
  constructor(
    @Inject(DB_CLIENT) private readonly client: DbClient,
    @Inject(SERVER_ENV) private readonly env: ServerEnv,
  ) {}

  async check(signal: AbortSignal): Promise<ComponentHealth> {
    const start = performance.now();
    try {
      await withTimeout(this.client.pool.query('SELECT 1'), this.env.healthTimeoutMs, signal);
      return { status: 'up', latencyMs: elapsedSince(start) };
    } catch (error: unknown) {
      return down(classifyError(error, signal), elapsedSince(start), 'postgres');
    }
  }
}
