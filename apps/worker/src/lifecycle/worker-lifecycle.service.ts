import { Inject, Injectable } from '@nestjs/common';
import { createIdempotentProducer, findMissingTopics, withTimeout } from '@lcc/adapters';
import type { DesiredTopic, Kafka, KafkaAdmin, KafkaProducer } from '@lcc/adapters';
import type { DbClient } from '@lcc/db';
import type { Logger } from 'pino';

import { DESIRED_TOPICS, ROOT_LOGGER } from '../config/env.module.js';
import { DB_CLIENT } from '../infra/database.module.js';
import { KAFKA_CLIENT } from '../infra/kafka.module.js';

// 부팅 단계별 제한 시간과 하트비트 주기
export const BOOT_STEP_TIMEOUT_MS = 10_000;
export const SHUTDOWN_STEP_TIMEOUT_MS = 3_000;
// 부팅 실패 후 정리 단계 제한 시간. 이미 실패한 연결(도달 불가 브로커 등)의 해제를 오래 기다리지 않는다.
export const BOOT_FAILURE_CLEANUP_STEP_TIMEOUT_MS = 1_000;
export const HEARTBEAT_INTERVAL_MS = 30_000;

export interface StopOptions {
  // 정리 단계별 제한 시간 (기본 SHUTDOWN_STEP_TIMEOUT_MS)
  readonly stepTimeoutMs?: number;
}

export class WorkerBootError extends Error {
  override readonly name = 'WorkerBootError';

  constructor(
    readonly step: string,
    readonly reason: string,
  ) {
    super(`worker boot step "${step}" failed: ${reason}`);
  }
}

// 로그용 오류 요약 (연결 문자열이 섞이지 않도록 메시지만, URL은 가린다)
function describe(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';
  return message.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>');
}

// worker 수명 주기: 부팅 점검 -> ready 로그 -> 하트비트 유지 -> 순서 있는 종료.
// M0에는 컨슈머/outbox relay가 없다.
@Injectable()
export class WorkerLifecycleService {
  private producer: KafkaProducer | undefined;
  private admin: KafkaAdmin | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private stopping: Promise<void> | undefined;

  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    @Inject(KAFKA_CLIENT) private readonly kafka: Kafka,
    @Inject(DESIRED_TOPICS) private readonly topics: readonly DesiredTopic[],
    @Inject(ROOT_LOGGER) private readonly logger: Logger,
  ) {}

  get isRunning(): boolean {
    return this.heartbeat !== undefined;
  }

  // 각 단계 실패 시 WorkerBootError를 던진다 (호출자가 정리 후 종료 코드 1로 끝낸다).
  // 부팅 도중 stop()이 호출되면(시그널) 각 단계 직후 중단하고 더 이상 자원을 만들지 않는다.
  async start(): Promise<void> {
    await this.step('postgres', () => this.db.pool.query('SELECT 1'));
    if (this.abortedByStop()) {
      return;
    }

    const producer = createIdempotentProducer(this.kafka);
    this.producer = producer;
    await this.step('kafka producer', () => producer.connect());
    if (this.abortedByStop()) {
      return;
    }

    const admin = this.kafka.admin();
    this.admin = admin;
    await this.step('kafka admin', () => admin.connect());
    if (this.abortedByStop()) {
      return;
    }
    const missing = await this.step('kafka topics', () =>
      findMissingTopics(admin, this.topics, { timeoutMs: BOOT_STEP_TIMEOUT_MS }),
    );
    if (this.abortedByStop()) {
      return;
    }
    if (missing.length > 0) {
      this.logger.warn({ missing, count: missing.length }, 'kafka topics are missing; run make topics');
    }

    // 대기 중인 promise만으로는 Node가 살아 있지 않으므로 ref된 interval로 프로세스를 유지한다
    this.heartbeat = setInterval(() => {
      this.logHeartbeat();
    }, HEARTBEAT_INTERVAL_MS);
    this.logger.info({ topics: this.topics.length, missingTopics: missing.length }, 'worker ready');
  }

  // 종료 순서: 하트비트 해제 -> producer/admin 해제 -> pg 풀 종료. 여러 번 호출해도 한 번만 수행한다
  // (먼저 호출된 쪽의 옵션이 적용된다).
  stop(options: StopOptions = {}): Promise<void> {
    this.stopping ??= this.runStop(options.stepTimeoutMs ?? SHUTDOWN_STEP_TIMEOUT_MS);
    return this.stopping;
  }

  private async runStop(stepTimeoutMs: number): Promise<void> {
    if (this.heartbeat !== undefined) {
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
    const producer = this.producer;
    const admin = this.admin;
    this.producer = undefined;
    this.admin = undefined;
    await Promise.all([
      producer === undefined ? Promise.resolve() : this.shutdownStep('kafka producer', () => producer.disconnect(), stepTimeoutMs),
      admin === undefined ? Promise.resolve() : this.shutdownStep('kafka admin', () => admin.disconnect(), stepTimeoutMs),
    ]);
    await this.shutdownStep('postgres pool', () => this.db.close(), stepTimeoutMs);
    this.logger.info('worker stopped');
  }

  // stop()이 이미 호출됐으면 부팅을 중단한다. stop()이 스냅샷을 뜬 뒤 만든 자원은 없으므로 누수되지 않는다.
  private abortedByStop(): boolean {
    if (this.stopping === undefined) {
      return false;
    }
    this.logger.info('worker start aborted by shutdown');
    return true;
  }

  private logHeartbeat(): void {
    const { pool } = this.db;
    this.logger.info(
      { pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } },
      'worker heartbeat',
    );
  }

  private async step<T>(name: string, run: () => Promise<T>): Promise<T> {
    try {
      return await withTimeout(run(), BOOT_STEP_TIMEOUT_MS);
    } catch (error: unknown) {
      throw new WorkerBootError(name, describe(error));
    }
  }

  private async shutdownStep(name: string, run: () => Promise<void>, timeoutMs: number): Promise<void> {
    try {
      await withTimeout(run(), timeoutMs);
    } catch (error: unknown) {
      this.logger.warn({ step: name, error: describe(error) }, 'worker shutdown step failed');
    }
  }
}
