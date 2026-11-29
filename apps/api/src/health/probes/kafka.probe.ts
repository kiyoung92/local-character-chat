import { Inject, Injectable, Logger } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { withTimeout } from '@lcc/adapters';
import type { Kafka, KafkaAdmin, ServerEnv } from '@lcc/adapters';
import type { ComponentHealth } from '@lcc/shared';

import { SERVER_ENV } from '../../config/env.module.js';
import { KAFKA_CLIENT } from '../../infra/kafka.module.js';
import type { ComponentProbe } from './component-probe.js';
import { classifyError, describeError, down, elapsedSince } from './component-probe.js';

interface AdminSession {
  readonly admin: KafkaAdmin;
  readonly connected: Promise<void>;
}

const DISCONNECT_TIMEOUT_MS = 2_000;

// Kafka: 수명이 긴 admin 클라이언트 하나를 지연 연결해 listTopics로 확인한다.
// 실패하면 admin을 끊어 librdkafka 재연결 로그 폭주를 막고, 다음 체크에서 다시 연결한다.
@Injectable()
export class KafkaProbe implements ComponentProbe, OnApplicationShutdown {
  private readonly logger = new Logger(KafkaProbe.name);
  private session: AdminSession | undefined;

  constructor(
    @Inject(KAFKA_CLIENT) private readonly kafka: Kafka,
    @Inject(SERVER_ENV) private readonly env: ServerEnv,
  ) {}

  async check(signal: AbortSignal): Promise<ComponentHealth> {
    const start = performance.now();
    const session = this.ensureSession();
    const timeoutMs = this.env.healthTimeoutMs;
    try {
      await withTimeout(session.connected, timeoutMs, signal);
      const remaining = Math.max(1, timeoutMs - elapsedSince(start));
      await withTimeout(session.admin.listTopics({ timeout: remaining }), remaining, signal);
      return { status: 'up', latencyMs: elapsedSince(start) };
    } catch (error: unknown) {
      this.discard(session);
      const code = classifyError(error, signal);
      // 원인 파악용 서버 로그 (응답에는 정제된 코드/메시지만 나간다)
      this.logger.debug({ code, error: describeError(error) }, 'kafka health check failed');
      return down(code, elapsedSince(start), 'kafka');
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const session = this.session;
    this.session = undefined;
    if (session !== undefined) {
      await this.disconnect(session);
    }
  }

  private ensureSession(): AdminSession {
    if (this.session === undefined) {
      const admin = this.kafka.admin();
      const connected = admin.connect();
      // 연결 실패는 check()에서 처리한다. 여기서는 unhandled rejection만 막는다.
      connected.catch(() => undefined);
      this.session = { admin, connected };
    }
    return this.session;
  }

  // 응답 지연을 막기 위해 해제는 백그라운드로 진행한다
  private discard(session: AdminSession): void {
    if (this.session === session) {
      this.session = undefined;
    }
    void this.disconnect(session);
  }

  private async disconnect(session: AdminSession): Promise<void> {
    try {
      await withTimeout(session.admin.disconnect(), DISCONNECT_TIMEOUT_MS);
    } catch (error: unknown) {
      this.logger.debug({ error: error instanceof Error ? error.message : 'unknown' }, 'kafka admin disconnect failed');
    }
  }
}
