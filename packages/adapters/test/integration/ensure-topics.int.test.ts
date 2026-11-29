import path from 'node:path';

import { startKafka } from '@lcc/testing';
import type { KafkaTestContainer } from '@lcc/testing';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createKafka, ensureTopics, expandTopics, findMissingTopics, loadTopicsConfig } from '../../src/index.js';
import type { DesiredTopic, KafkaAdmin } from '../../src/index.js';
import { WORKSPACE_ROOT } from '../support.js';

// AC5: 실제 Kafka(KRaft)에 28개 토픽을 만들고, 재실행하면 아무것도 만들지 않는다

let kafka: KafkaTestContainer;
let admin: KafkaAdmin;
let desired: readonly DesiredTopic[];

beforeAll(async () => {
  const config = await loadTopicsConfig(path.join(WORKSPACE_ROOT, 'config', 'topics.yaml'));
  if (!config.ok) {
    throw new Error(config.error.message);
  }
  desired = expandTopics(config.value);

  kafka = await startKafka();
  const client = createKafka({ clientId: 'lcc-adapters-test', brokers: [kafka.brokers] }, pino({ level: 'silent' }));
  admin = client.admin();
  await admin.connect();
});

afterAll(async () => {
  await admin.disconnect().catch(() => undefined);
  await kafka.container.stop();
});

describe('ensureTopics (실제 Kafka)', () => {
  it('처음 실행하면 28개 토픽을 모두 만든다', async () => {
    const before = await findMissingTopics(admin, desired, { timeoutMs: 15_000 });
    expect(before).toHaveLength(28);

    const result = await ensureTopics(admin, desired, { timeoutMs: 30_000 });

    expect(result.created).toHaveLength(28);
    expect(result.existing).toEqual([]);
    expect(result.mismatched).toEqual([]);
    // 새 브로커에서는 createTopics 직후 listTopics 메타데이터에 마지막 토픽이 아직 보이지 않을 수 있다 (최종 일관성).
    // 완료 직후 한 번이 아니라 짧은 제한 시간 안에 모든 토픽이 보이는지 확인한다.
    await vi.waitFor(
      async () => {
        expect(await findMissingTopics(admin, desired, { timeoutMs: 15_000 })).toEqual([]);
      },
      { timeout: 15_000, interval: 250 },
    );
  });

  it('모든 토픽이 파티션 3개로 만들어진다', async () => {
    const metadata = await admin.fetchTopicMetadata({ topics: desired.map((topic) => topic.name), timeout: 30_000 });

    expect(metadata).toHaveLength(28);
    for (const topic of metadata) {
      expect(topic.partitions, topic.name).toHaveLength(3);
    }
  });

  it('두 번째 실행은 0개를 만들고 28개가 이미 있다고 보고한다 (멱등)', async () => {
    const result = await ensureTopics(admin, desired, { timeoutMs: 30_000 });

    expect(result.created).toEqual([]);
    expect(result.existing).toHaveLength(28);
    expect(result.mismatched).toEqual([]);
  });

  it('원하는 파티션 수가 다르면 기존 토픽을 바꾸지 않고 mismatched로 보고한다', async () => {
    const first = desired[0];
    if (first === undefined) {
      throw new Error('no desired topics');
    }

    const result = await ensureTopics(admin, [{ ...first, partitions: 5 }], { timeoutMs: 30_000 });

    expect(result.created).toEqual([]);
    expect(result.mismatched).toEqual([{ name: first.name, reason: 'expected 5 partitions, found 3' }]);
    const metadata = await admin.fetchTopicMetadata({ topics: [first.name], timeout: 15_000 });
    expect(metadata[0]?.partitions).toHaveLength(3);
  });
});
