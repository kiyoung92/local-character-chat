import 'reflect-metadata';

import type { NestApplicationOptions } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  createRootLogger,
  expandTopics,
  findWorkspaceRoot,
  loadModelsConfig,
  loadRuntimeEnv,
  loadTopicsConfig,
  parseServerEnv,
} from '@lcc/adapters';
import { Logger as NestPinoLogger } from 'nestjs-pino';

import { BOOT_FAILURE_CLEANUP_STEP_TIMEOUT_MS, WorkerLifecycleService } from './lifecycle/worker-lifecycle.service.js';
import { WorkerModule } from './worker.module.js';

// worker 진입점: env/설정 검증 -> 부팅 점검 -> ready. SIGTERM/SIGINT에서 순서대로 정리하고 종료 코드 0으로 끝난다.

const FORCE_EXIT_MS = 10_000;
// 부팅 실패 후 정리 전체의 상한. 부팅 단계 제한 시간(10초)과 합쳐 약 12초 안에 종료 코드 1로 끝나게 한다.
const BOOT_FAILURE_EXIT_MS = 1_500;

// NestApplicationContextOptions는 클래스 타입이라 필요한 필드만 고른 타입으로 선언한다
const CONTEXT_OPTIONS: Readonly<Pick<NestApplicationOptions, 'bufferLogs'>> = { bufferLogs: true };

function fail(message: string): never {
  process.stderr.write(`worker: ${message}\n`);
  process.exit(1);
}

function resolvePrettyTarget(nodeEnv: string): string | undefined {
  if (nodeEnv !== 'development') {
    return undefined;
  }
  try {
    return new URL(import.meta.resolve('pino-pretty')).pathname;
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const workspaceRoot = findWorkspaceRoot(import.meta.dirname);
  if (workspaceRoot === undefined) {
    fail('cannot find the workspace root (pnpm-workspace.yaml)');
  }
  const rawEnv = loadRuntimeEnv(workspaceRoot);
  if (!rawEnv.ok) {
    fail(rawEnv.error.message);
  }
  const env = parseServerEnv(rawEnv.value, workspaceRoot);
  if (!env.ok) {
    fail(env.error.message);
  }
  const [models, topics] = await Promise.all([
    loadModelsConfig(env.value.modelsConfigPath),
    loadTopicsConfig(env.value.topicsConfigPath),
  ]);
  if (!models.ok) {
    fail(models.error.message);
  }
  if (!topics.ok) {
    fail(topics.error.message);
  }

  const prettyTarget = resolvePrettyTarget(env.value.nodeEnv);
  const logger = createRootLogger({
    name: 'worker',
    level: env.value.logLevel,
    ...(prettyTarget === undefined ? {} : { prettyTarget }),
  });

  const app = await NestFactory.createApplicationContext(
    WorkerModule.forRoot({ env: env.value, models: models.value, topics: expandTopics(topics.value), logger }),
    CONTEXT_OPTIONS,
  );
  app.useLogger(app.get(NestPinoLogger));
  const lifecycle = app.get(WorkerLifecycleService);

  let shuttingDown = false;
  // 시그널 핸들러(클로저)가 바꾸는 값이라 함수로 읽는다 (await 이후의 좁혀진 타입을 쓰지 않게)
  const isShuttingDown = (): boolean => shuttingDown;
  const shutdown = (signal: NodeJS.Signals, exitCode: number): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'worker shutting down');
    // 정리가 멈추면 강제 종료한다 (unref: 이 타이머 자체가 프로세스를 붙잡지 않게)
    setTimeout(() => {
      logger.error('worker shutdown timed out; forcing exit');
      process.exit(1);
    }, FORCE_EXIT_MS).unref();
    void lifecycle
      .stop()
      .then(() => app.close())
      .then(
        () => {
          process.exit(exitCode);
        },
        (error: unknown) => {
          logger.error({ error: error instanceof Error ? error.message : 'unknown' }, 'worker shutdown failed');
          process.exit(1);
        },
      );
  };
  process.once('SIGTERM', () => {
    shutdown('SIGTERM', 0);
  });
  process.once('SIGINT', () => {
    shutdown('SIGINT', 0);
  });

  try {
    await lifecycle.start();
  } catch (error: unknown) {
    // 시그널로 이미 종료 중이면 부팅 실패는 정리 과정의 부산물이다 (shutdown 경로가 종료 코드를 정한다)
    if (isShuttingDown()) {
      return;
    }
    logger.error({ error: error instanceof Error ? error.message : 'unknown' }, 'worker failed to start');
    shuttingDown = true;
    setTimeout(() => process.exit(1), BOOT_FAILURE_EXIT_MS).unref();
    await lifecycle.stop({ stepTimeoutMs: BOOT_FAILURE_CLEANUP_STEP_TIMEOUT_MS });
    await app.close();
    process.exit(1);
  }
}

try {
  await main();
} catch (error: unknown) {
  process.stderr.write(`worker: failed to start: ${error instanceof Error ? error.name : 'unknown error'}\n`);
  process.exit(1);
}
