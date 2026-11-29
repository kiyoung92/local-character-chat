import 'reflect-metadata';

import {
  createRootLogger,
  findWorkspaceRoot,
  isLoopbackHost,
  loadModelsConfig,
  loadRuntimeEnv,
  loadTopicsConfig,
  parseServerEnv,
} from '@lcc/adapters';

import { createApp } from './app.factory.js';

// api 진입점: env/설정 검증 -> 앱 생성 -> listen. 검증 실패 시 어디에도 연결하지 않고 종료 코드 1로 끝난다.
// SIGTERM/SIGINT에서는 app.close()로 정리한 뒤 종료 코드 0으로 끝난다 (worker와 같은 10초 강제 종료 타이머).

const FORCE_EXIT_MS = 10_000;

function fail(message: string): never {
  process.stderr.write(`api: ${message}\n`);
  process.exit(1);
}

// 개발 모드에서만 pino-pretty를 쓴다 (설치돼 있지 않으면 JSON 로그)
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

async function bootstrap(): Promise<void> {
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
  // topics.yaml도 부팅 시 검증한다 (M3부터 api가 outbox 이벤트 토픽을 쓴다). 지금은 검증만 하고 DI로 넘기지 않는다.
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
    name: 'api',
    level: env.value.logLevel,
    ...(prettyTarget === undefined ? {} : { prettyTarget }),
  });

  if (!isLoopbackHost(env.value.apiHost)) {
    // Host 허용 목록은 루프백 이름만 담으므로 LAN에서 접근해도 421이 되지만, 노출 자체를 경고한다
    logger.warn({ host: env.value.apiHost }, 'API_HOST is not a loopback address; the api is reachable from other hosts');
  }

  const app = await createApp({ env: env.value, models: models.value, logger });

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals): void => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'api shutting down');
    // 정리가 멈추면 강제 종료한다 (unref: 이 타이머 자체가 프로세스를 붙잡지 않게)
    setTimeout(() => {
      logger.error('api shutdown timed out; forcing exit');
      process.exit(1);
    }, FORCE_EXIT_MS).unref();
    void app.close().then(
      () => {
        process.exit(0);
      },
      (error: unknown) => {
        logger.error({ error: error instanceof Error ? error.message : 'unknown' }, 'api shutdown failed');
        process.exit(1);
      },
    );
  };
  // listen 전에 등록해 기동 중 시그널도 정리 경로를 타게 한다
  process.once('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.once('SIGINT', () => {
    shutdown('SIGINT');
  });

  await app.listen(env.value.apiPort, env.value.apiHost);
  logger.info({ host: env.value.apiHost, port: env.value.apiPort }, 'api listening');
}

try {
  await bootstrap();
} catch (error: unknown) {
  process.stderr.write(`api: failed to start: ${error instanceof Error ? error.name : 'unknown error'}\n`);
  if (error instanceof Error && error.stack !== undefined) {
    process.stderr.write(`${error.stack}\n`);
  }
  process.exit(1);
}
