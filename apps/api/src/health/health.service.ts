import { Inject, Injectable, Logger } from '@nestjs/common';
import { OperationTimeoutError, withTimeout } from '@lcc/adapters';
import type { ServerEnv } from '@lcc/adapters';
import type {
  ComponentDown,
  HealthComponents,
  HealthResponse,
  HealthStatus,
  OptionalComponentHealth,
} from '@lcc/shared';

import { SERVER_ENV } from '../config/env.module.js';
import type { ComponentProbe, OllamaProbePort, OptionalComponentProbe } from './probes/component-probe.js';
import {
  down,
  elapsedSince,
  IMAGE_GENERATOR_STATUS,
  KAFKA_PROBE,
  OLLAMA_PROBE,
  POSTGRES_PROBE,
  RERANKER_STATUS,
} from './probes/component-probe.js';

// 프로브가 자체 제한 시간을 지키지 못할 때를 대비한 여유 시간
const PROBE_GRACE_MS = 250;

// 전체 상태 집계 규칙
// - postgres down -> down
// - kafka down, ollama down, 또는 기본(isDefault) 모델 미설치 -> degraded
// - 그 외 ok. reranker, imageGenerator는 M0에서 집계에 영향을 주지 않는다.
export function aggregateHealth(components: HealthComponents): HealthStatus {
  if (components.postgres.status === 'down') {
    return 'down';
  }
  if (components.kafka.status === 'down' || components.ollama.status === 'down') {
    return 'degraded';
  }
  if (components.ollama.models.some((model) => model.isDefault && !model.installed)) {
    return 'degraded';
  }
  return 'ok';
}

@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  constructor(
    @Inject(POSTGRES_PROBE) private readonly postgres: ComponentProbe,
    @Inject(KAFKA_PROBE) private readonly kafka: ComponentProbe,
    @Inject(OLLAMA_PROBE) private readonly ollama: OllamaProbePort,
    @Inject(RERANKER_STATUS) private readonly reranker: OptionalComponentProbe,
    @Inject(IMAGE_GENERATOR_STATUS) private readonly imageGenerator: OptionalComponentProbe,
    @Inject(SERVER_ENV) private readonly env: ServerEnv,
  ) {}

  async check(): Promise<HealthResponse> {
    const timeoutMs = this.env.healthTimeoutMs;
    // 모든 프로브를 병렬로 실행하고 각각 HEALTH_TIMEOUT_MS로 제한한다
    const [postgres, kafka, ollama, reranker, imageGenerator] = await Promise.all([
      this.guard('postgres', (signal) => this.postgres.check(signal), timeoutMs),
      this.guard('kafka', (signal) => this.kafka.check(signal), timeoutMs),
      this.guard('ollama', (signal) => this.ollama.check(signal), timeoutMs),
      this.guardOptional('reranker', (signal) => this.reranker.check(signal), timeoutMs),
      this.guardOptional('imageGenerator', (signal) => this.imageGenerator.check(signal), timeoutMs),
    ]);
    const components: HealthComponents = { postgres, kafka, ollama, reranker, imageGenerator };
    return { status: aggregateHealth(components), checkedAt: new Date().toISOString(), components };
  }

  // 프로브 제한 시간 초과/예외를 정제된 down 값으로 바꾼다
  private async guard<T>(
    component: string,
    run: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number,
  ): Promise<T | ComponentDown> {
    const start = performance.now();
    try {
      return await withTimeout(run(AbortSignal.timeout(timeoutMs)), timeoutMs + PROBE_GRACE_MS);
    } catch (error: unknown) {
      if (error instanceof OperationTimeoutError) {
        return down('TIMEOUT', elapsedSince(start), component);
      }
      this.logger.warn({ component, error: error instanceof Error ? error.name : 'unknown' }, 'health probe threw');
      return down('UNKNOWN', elapsedSince(start), component);
    }
  }

  private async guardOptional(
    component: string,
    run: (signal: AbortSignal) => Promise<OptionalComponentHealth>,
    timeoutMs: number,
  ): Promise<OptionalComponentHealth> {
    try {
      return await withTimeout(run(AbortSignal.timeout(timeoutMs)), timeoutMs + PROBE_GRACE_MS);
    } catch (error: unknown) {
      this.logger.warn({ component, error: error instanceof Error ? error.name : 'unknown' }, 'health status threw');
      return { status: 'down', provider: 'unknown', detail: 'status check failed' };
    }
  }
}
