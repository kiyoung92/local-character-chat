import { createKafka, createRootLogger, ensureTopics, expandTopics, loadTopicsConfig, withTimeout } from '@lcc/adapters';

import { loadCliRuntime } from './runtime.js';

// make topics: config/topics.yaml 기준으로 없는 토픽만 만든다 (멱등). 파티션 수가 다른 토픽이 있으면 종료 코드 1.

const CONNECT_TIMEOUT_MS = 10_000;

async function main(): Promise<number> {
  const runtime = loadCliRuntime(import.meta.dirname);
  if (!runtime.ok) {
    process.stderr.write(`topics: ${runtime.error}\n`);
    return 1;
  }
  const { env } = runtime.value;
  const config = await loadTopicsConfig(env.topicsConfigPath);
  if (!config.ok) {
    process.stderr.write(`topics: ${config.error.message}\n`);
    return 1;
  }
  const desired = expandTopics(config.value);

  // librdkafka 경고/오류만 stderr로 (JSON)
  const logger = createRootLogger({ name: 'topics', level: 'warn' });
  const kafka = createKafka({ clientId: `${env.kafkaClientId}-topics`, brokers: env.kafkaBrokers }, logger);
  const admin = kafka.admin();
  try {
    await withTimeout(admin.connect(), CONNECT_TIMEOUT_MS);
    const result = await ensureTopics(admin, desired, { timeoutMs: CONNECT_TIMEOUT_MS });
    for (const name of result.created) {
      process.stdout.write(`created  ${name}\n`);
    }
    for (const mismatch of result.mismatched) {
      process.stdout.write(`mismatch ${mismatch.name}: ${mismatch.reason}\n`);
    }
    process.stdout.write(
      `topics: ${String(result.created.length)} created, ${String(result.existing.length)} existing, ${String(result.mismatched.length)} mismatched (desired ${String(desired.length)})\n`,
    );
    return result.mismatched.length > 0 ? 1 : 0;
  } catch (error: unknown) {
    process.stderr.write(`topics: failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
    return 1;
  } finally {
    await withTimeout(admin.disconnect(), CONNECT_TIMEOUT_MS).catch(() => undefined);
  }
}

process.exitCode = await main();
