import { KafkaJS } from '@confluentinc/kafka-javascript';
import type { Kafka, KafkaAdmin } from '@lcc/adapters';
import { describe, expect, it, vi } from 'vitest';

import { KafkaProbe } from '../src/health/probes/kafka.probe.js';
import { buildEnv } from './support.js';

// KafkaProbe: 지연 연결된 admin 하나를 재사용하고, 실패하면 끊은 뒤 다음 체크에서 새로 연결한다 (가짜 Kafka/Admin)

interface AdminScript {
  readonly connect?: () => Promise<void>;
  readonly listTopics?: () => Promise<string[]>;
  readonly disconnect?: () => Promise<void>;
}

interface FakeKafkaHarness {
  readonly kafka: Kafka;
  // 'admin<N>.connect' 같은 호출 기록
  readonly events: string[];
  readonly adminCount: () => number;
}

function unsupported(name: string): () => Promise<never> {
  return () => Promise.reject(new Error(`${name} is not implemented by the fake`));
}

// admin()을 부를 때마다 scripts의 다음 항목(마지막 항목은 반복)으로 동작하는 admin을 만든다
function createFakeKafka(scripts: readonly AdminScript[]): FakeKafkaHarness {
  const events: string[] = [];
  let created = 0;

  const buildAdmin = (script: AdminScript, id: number): KafkaAdmin => ({
    connect: () => {
      events.push(`admin${String(id)}.connect`);
      return script.connect?.() ?? Promise.resolve();
    },
    disconnect: () => {
      events.push(`admin${String(id)}.disconnect`);
      return script.disconnect?.() ?? Promise.resolve();
    },
    listTopics: () => {
      events.push(`admin${String(id)}.listTopics`);
      return script.listTopics?.() ?? Promise.resolve(['topic.a']);
    },
    createTopics: unsupported('createTopics'),
    deleteTopics: unsupported('deleteTopics'),
    clusterId: unsupported('clusterId'),
    listGroups: unsupported('listGroups'),
    describeGroups: unsupported('describeGroups'),
    deleteGroups: unsupported('deleteGroups'),
    fetchOffsets: unsupported('fetchOffsets'),
    deleteTopicRecords: unsupported('deleteTopicRecords'),
    fetchTopicMetadata: unsupported('fetchTopicMetadata'),
    fetchTopicOffsets: unsupported('fetchTopicOffsets'),
    fetchTopicOffsetsByTimestamp: unsupported('fetchTopicOffsetsByTimestamp'),
  });

  // 실제 Kafka 클래스를 상속해 admin()만 대체한다 (생성만으로는 브로커에 연결하지 않는다)
  class FakeKafkaClient extends KafkaJS.Kafka {
    override admin(): KafkaAdmin {
      created += 1;
      const script = scripts[Math.min(created, scripts.length) - 1] ?? {};
      return buildAdmin(script, created);
    }
  }
  return { kafka: new FakeKafkaClient(), events, adminCount: () => created };
}

function buildProbe(scripts: readonly AdminScript[], healthTimeoutMs = 300): { readonly probe: KafkaProbe; readonly harness: FakeKafkaHarness } {
  const harness = createFakeKafka(scripts);
  return { probe: new KafkaProbe(harness.kafka, buildEnv({ HEALTH_TIMEOUT_MS: String(healthTimeoutMs) })), harness };
}

const never = (): Promise<never> => new Promise<never>(() => undefined);

describe('KafkaProbe.check', () => {
  it('연결과 listTopics가 성공하면 up이고 이후 체크는 같은 admin을 재사용한다', async () => {
    const { probe, harness } = buildProbe([{}]);

    const first = await probe.check(new AbortController().signal);
    const second = await probe.check(new AbortController().signal);

    expect(first).toMatchObject({ status: 'up' });
    expect(second).toMatchObject({ status: 'up' });
    expect(harness.adminCount()).toBe(1);
    expect(harness.events).toEqual(['admin1.connect', 'admin1.listTopics', 'admin1.listTopics']);
    await probe.onApplicationShutdown();
  });

  it('listTopics가 실패하면 down이고 그 admin을 끊으며, 다음 체크는 kafka.admin()을 다시 불러 up이 된다', async () => {
    const { probe, harness } = buildProbe([
      { listTopics: () => Promise.reject(new Error('Local: Broker transport failure')) },
      {},
    ]);

    const failed = await probe.check(new AbortController().signal);

    expect(failed).toMatchObject({ status: 'down', error: { code: 'CONNECTION_FAILED', message: 'kafka: connection failed' } });
    // 해제는 백그라운드로 진행되므로 완료를 기다린다
    await vi.waitFor(() => {
      expect(harness.events).toContain('admin1.disconnect');
    });
    expect(harness.adminCount()).toBe(1);

    const recovered = await probe.check(new AbortController().signal);

    expect(recovered).toMatchObject({ status: 'up' });
    expect(harness.adminCount()).toBe(2);
    expect(harness.events).toContain('admin2.connect');
    expect(harness.events).toContain('admin2.listTopics');
    // 새 admin은 끊기지 않았다
    expect(harness.events).not.toContain('admin2.disconnect');
    await probe.onApplicationShutdown();
    expect(harness.events).toContain('admin2.disconnect');
  });

  it('연결(connect) 자체가 실패해도 down이고 admin을 끊으며 listTopics는 호출하지 않는다', async () => {
    const { probe, harness } = buildProbe([{ connect: () => Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:1')) }]);

    const result = await probe.check(new AbortController().signal);

    expect(result).toMatchObject({ status: 'down', error: { code: 'CONNECTION_FAILED' } });
    await vi.waitFor(() => {
      expect(harness.events).toContain('admin1.disconnect');
    });
    expect(harness.events).not.toContain('admin1.listTopics');
  });

  it('응답하지 않으면 제한 시간 안에 TIMEOUT이고 admin을 끊는다', async () => {
    const { probe, harness } = buildProbe([{ listTopics: never }], 150);
    const started = performance.now();

    const result = await probe.check(new AbortController().signal);

    expect(result).toMatchObject({ status: 'down', error: { code: 'TIMEOUT', message: 'kafka: health check timed out' } });
    expect(performance.now() - started).toBeLessThan(1_500);
    await vi.waitFor(() => {
      expect(harness.events).toContain('admin1.disconnect');
    });
  });

  it('연결이 끝나지 않아도(connect hang) TIMEOUT이다', async () => {
    const { probe, harness } = buildProbe([{ connect: never }], 150);

    const result = await probe.check(new AbortController().signal);

    expect(result).toMatchObject({ status: 'down', error: { code: 'TIMEOUT' } });
    expect(harness.events).not.toContain('admin1.listTopics');
  });

  it('실패 응답에 브로커 주소나 원본 오류 메시지가 담기지 않는다', async () => {
    const { probe } = buildProbe([{ listTopics: () => Promise.reject(new Error('connect ECONNREFUSED 192.0.2.7:19092 example-secret-detail')) }]);

    const result = await probe.check(new AbortController().signal);

    expect(JSON.stringify(result)).not.toContain('192.0.2.7');
    expect(JSON.stringify(result)).not.toContain('example-secret-detail');
  });

  it('해제(disconnect)가 실패해도 체크 결과에는 영향이 없고 다음 체크가 새로 연결한다', async () => {
    const { probe, harness } = buildProbe([
      { listTopics: () => Promise.reject(new Error('Broker transport failure')), disconnect: () => Promise.reject(new Error('already closed')) },
      {},
    ]);

    const failed = await probe.check(new AbortController().signal);
    const recovered = await probe.check(new AbortController().signal);

    expect(failed.status).toBe('down');
    expect(recovered.status).toBe('up');
    expect(harness.adminCount()).toBe(2);
    await probe.onApplicationShutdown();
  });
});

describe('KafkaProbe.onApplicationShutdown', () => {
  it('현재 세션의 admin을 끊는다', async () => {
    const { probe, harness } = buildProbe([{}]);
    await probe.check(new AbortController().signal);
    expect(harness.events).not.toContain('admin1.disconnect');

    await probe.onApplicationShutdown();

    expect(harness.events.filter((event) => event === 'admin1.disconnect')).toHaveLength(1);
  });

  it('세션이 없으면(체크한 적 없음) admin을 만들지도 끊지도 않는다', async () => {
    const { probe, harness } = buildProbe([{}]);

    await expect(probe.onApplicationShutdown()).resolves.toBeUndefined();

    expect(harness.adminCount()).toBe(0);
    expect(harness.events).toEqual([]);
  });

  it('두 번 호출해도 한 번만 끊는다', async () => {
    const { probe, harness } = buildProbe([{}]);
    await probe.check(new AbortController().signal);

    await probe.onApplicationShutdown();
    await probe.onApplicationShutdown();

    expect(harness.events.filter((event) => event === 'admin1.disconnect')).toHaveLength(1);
  });

  it('disconnect가 실패해도 종료는 reject되지 않는다', async () => {
    const { probe } = buildProbe([{ disconnect: () => Promise.reject(new Error('boom')) }]);
    await probe.check(new AbortController().signal);

    await expect(probe.onApplicationShutdown()).resolves.toBeUndefined();
  });

  it('이미 실패해 버려진 세션은 다시 끊지 않는다 (현재 세션만 대상)', async () => {
    const { probe, harness } = buildProbe([{ listTopics: () => Promise.reject(new Error('Broker transport failure')) }]);
    await probe.check(new AbortController().signal);
    await vi.waitFor(() => {
      expect(harness.events).toContain('admin1.disconnect');
    });

    await probe.onApplicationShutdown();

    expect(harness.events.filter((event) => event === 'admin1.disconnect')).toHaveLength(1);
  });
});
