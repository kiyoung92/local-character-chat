import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createKafka } from '@lcc/adapters';
import { distEntry, runNode, serverEnv, startKafka } from '@lcc/testing';
import type { KafkaTestContainer } from '@lcc/testing';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AC5: make topics (dist/cli/create-topics.js)는 28개 토픽을 만들고 재실행하면 0개를 만든다

let kafka: KafkaTestContainer;
const tempDirs: string[] = [];

beforeAll(async () => {
  kafka = await startKafka();
});

afterAll(async () => {
  await kafka.container.stop();
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

function cliEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return serverEnv({ DATABASE_URL: 'postgres://example_user:example_password@127.0.0.1:1/example_db', KAFKA_BROKERS: kafka.brokers, ...overrides });
}

async function listTopicNames(): Promise<string[]> {
  const client = createKafka({ clientId: 'lcc-topics-test', brokers: [kafka.brokers] }, pino({ level: 'silent' }));
  const admin = client.admin();
  await admin.connect();
  try {
    return (await admin.listTopics({ timeout: 15_000 })).sort();
  } finally {
    await admin.disconnect();
  }
}

describe('create-topics CLI', () => {
  it('처음 실행하면 28개를 만들고 종료 코드 0이다', async () => {
    const result = await runNode(distEntry('apps/worker/dist/cli/create-topics.js'), cliEnv(), { timeoutMs: 60_000 });

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain('topics: 28 created, 0 existing, 0 mismatched (desired 28)');
    expect(result.stdout.split('\n').filter((line) => line.startsWith('created  '))).toHaveLength(28);
    const names = await listTopicNames();
    expect(names).toHaveLength(28);
    expect(names).toContain('chat.message.v1');
    expect(names).toContain('chat.message.v1.retry.30s');
    expect(names).toContain('chat.message.v1.retry.5m');
    expect(names).toContain('chat.message.v1.dlq');
  });

  it('두 번째 실행은 0개 생성, 28개 기존으로 보고하고 종료 코드 0이다 (멱등)', async () => {
    const result = await runNode(distEntry('apps/worker/dist/cli/create-topics.js'), cliEnv(), { timeoutMs: 60_000 });

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain('topics: 0 created, 28 existing, 0 mismatched (desired 28)');
    expect(result.stdout).not.toContain('created  ');
  });

  it('파티션 수가 다른 기존 토픽이 있으면 변경하지 않고 mismatch를 출력하며 종료 코드 1이다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'lcc-topics-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'topics.yaml');
    await writeFile(
      file,
      `defaults: { partitions: 5, replication_factor: 1, retention_ms: 1000000 }
dlq_retention_ms: 2000000
retry_tiers: []
topics:
  - { name: chat.message.v1, key: session_id, events: [created], consumers: [] }
`,
    );

    const result = await runNode(distEntry('apps/worker/dist/cli/create-topics.js'), cliEnv({ TOPICS_CONFIG_PATH: file }), {
      timeoutMs: 60_000,
    });

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('mismatch chat.message.v1: expected 5 partitions, found 3');
    // 기본 토픽과 dlq 토픽(retry 티어 없음) 두 개가 모두 불일치로 보고된다
    expect(result.stdout).toContain('mismatch chat.message.v1.dlq: expected 5 partitions, found 3');
    expect(result.stdout).toContain('topics: 0 created, 2 existing, 2 mismatched (desired 2)');
    // 기존 토픽은 변경되거나 새로 만들어지지 않는다
    expect(await listTopicNames()).toHaveLength(28);
  });

  it('Kafka에 연결할 수 없으면 종료 코드 1이다', async () => {
    const result = await runNode(distEntry('apps/worker/dist/cli/create-topics.js'), cliEnv({ KAFKA_BROKERS: '127.0.0.1:1' }), {
      timeoutMs: 60_000,
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('topics: failed');
  });
});

describe('create-topics CLI: 검증 실패 (AC13, AC14)', () => {
  const SECRET = 'example-secret-value-never-printed';

  it('잘못된 환경 변수면 어디에도 연결하지 않고 종료 코드 1이며 값을 출력하지 않는다', async () => {
    const result = await runNode(
      distEntry('apps/worker/dist/cli/create-topics.js'),
      cliEnv({ DATABASE_URL: `mysql://example_user:${SECRET}@db.example/app`, KAFKA_BROKERS: '192.0.2.1:9092' }),
      { timeoutMs: 20_000 },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL');
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(SECRET);
    expect(result.elapsedMs).toBeLessThan(5_000);
  });

  it('topics.yaml이 잘못되면 경로가 담긴 오류와 함께 종료 코드 1이다', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'lcc-topics-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'topics.yaml');
    await writeFile(
      file,
      `defaults: { partitions: 3, replication_factor: 1, retention_ms: 1000 }
dlq_retention_ms: 2000
retry_tiers: []
topics:
  - { name: Bad_Name, key: k, events: [e], consumers: [] }
`,
    );

    const result = await runNode(distEntry('apps/worker/dist/cli/create-topics.js'), cliEnv({ TOPICS_CONFIG_PATH: file }), {
      timeoutMs: 20_000,
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(file);
    expect(result.stderr).toContain('topics[0].name');
  });
});
