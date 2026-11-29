import { describe, expect, it } from 'vitest';

import { ensureTopics, findMissingTopics } from '../src/index.js';
import type { DesiredTopic, TopicAdmin } from '../src/index.js';

interface CreateCall {
  readonly timeout: number | undefined;
  readonly topics: readonly { readonly topic: string; readonly numPartitions: number | undefined; readonly replicationFactor: number | undefined; readonly configEntries: readonly { readonly name: string; readonly value: string }[] | undefined }[];
}

// 상태를 가진 가짜 admin: 만든 토픽을 기억하고 호출 내역을 기록한다
class FakeTopicAdmin implements TopicAdmin {
  readonly createCalls: CreateCall[] = [];
  listCalls = 0;
  private readonly partitions = new Map<string, number>();
  // 메타데이터 응답에서 빼고 싶은 토픽
  private readonly hiddenMetadata = new Set<string>();

  // createTopics 응답값. false는 일부 토픽이 이미 있었다는 뜻이다 (TOPIC_ALREADY_EXISTS)
  createResult = true;
  // createTopics가 호출될 때 다른 클라이언트가 먼저 만들어 둔 것처럼 보이게 할 파티션 수 (토픽 이름 -> 수)
  private readonly concurrentlyCreated = new Map<string, number>();

  constructor(existing: Readonly<Record<string, number>> = {}) {
    for (const [name, count] of Object.entries(existing)) {
      this.partitions.set(name, count);
    }
  }

  // 목록 조회 이후 다른 곳에서 만든 토픽: createTopics 시점에 이 파티션 수로 존재하게 된다
  createConcurrently(name: string, partitions: number): void {
    this.concurrentlyCreated.set(name, partitions);
  }

  hideMetadataFor(name: string): void {
    this.hiddenMetadata.add(name);
  }

  listTopics(): Promise<string[]> {
    this.listCalls += 1;
    return Promise.resolve([...this.partitions.keys()]);
  }

  createTopics(options: Parameters<TopicAdmin['createTopics']>[0]): Promise<boolean> {
    this.createCalls.push({
      timeout: options.timeout,
      topics: options.topics.map((topic) => ({
        topic: topic.topic,
        numPartitions: topic.numPartitions,
        replicationFactor: topic.replicationFactor,
        configEntries: topic.configEntries,
      })),
    });
    for (const topic of options.topics) {
      this.partitions.set(topic.topic, this.concurrentlyCreated.get(topic.topic) ?? topic.numPartitions ?? 1);
    }
    return Promise.resolve(this.createResult);
  }

  fetchTopicMetadata(options?: { topics?: string[]; timeout?: number }): Promise<{ name: string; partitions: readonly unknown[] }[]> {
    const names = options?.topics ?? [...this.partitions.keys()];
    return Promise.resolve(
      names
        .filter((name) => this.partitions.has(name) && !this.hiddenMetadata.has(name))
        .map((name) => ({ name, partitions: Array.from({ length: this.partitions.get(name) ?? 0 }, (_, id) => ({ id })) })),
    );
  }
}

function desired(name: string, partitions = 3, retention = '604800000'): DesiredTopic {
  return { name, partitions, replicationFactor: 1, configEntries: [{ name: 'retention.ms', value: retention }] };
}

const DESIRED: readonly DesiredTopic[] = [desired('a.v1'), desired('a.v1.retry.30s'), desired('a.v1.dlq', 3, '2592000000')];

describe('ensureTopics', () => {
  it('없는 토픽만 파티션/복제 계수/보존 설정과 함께 생성한다', async () => {
    const admin = new FakeTopicAdmin({ 'a.v1': 3 });

    const result = await ensureTopics(admin, DESIRED);

    expect(result).toEqual({ created: ['a.v1.retry.30s', 'a.v1.dlq'], existing: ['a.v1'], mismatched: [] });
    expect(admin.createCalls).toHaveLength(1);
    expect(admin.createCalls[0]?.topics).toEqual([
      {
        topic: 'a.v1.retry.30s',
        numPartitions: 3,
        replicationFactor: 1,
        configEntries: [{ name: 'retention.ms', value: '604800000' }],
      },
      {
        topic: 'a.v1.dlq',
        numPartitions: 3,
        replicationFactor: 1,
        configEntries: [{ name: 'retention.ms', value: '2592000000' }],
      },
    ]);
  });

  it('두 번째 실행은 아무것도 만들지 않는다 (멱등)', async () => {
    const admin = new FakeTopicAdmin();

    const first = await ensureTopics(admin, DESIRED);
    const second = await ensureTopics(admin, DESIRED);

    expect(first.created).toHaveLength(3);
    expect(second).toEqual({ created: [], existing: DESIRED.map((topic) => topic.name), mismatched: [] });
    expect(admin.createCalls).toHaveLength(1);
  });

  it('모두 존재하면 createTopics를 호출하지 않는다', async () => {
    const admin = new FakeTopicAdmin({ 'a.v1': 3, 'a.v1.retry.30s': 3, 'a.v1.dlq': 3 });
    await ensureTopics(admin, DESIRED);
    expect(admin.createCalls).toEqual([]);
  });

  it('모두 새 토픽이면 메타데이터를 조회하지 않고 한 번에 만든다', async () => {
    const admin = new FakeTopicAdmin();
    const result = await ensureTopics(admin, DESIRED);
    expect(result.existing).toEqual([]);
    expect(admin.createCalls).toHaveLength(1);
    expect(admin.createCalls[0]?.topics).toHaveLength(3);
  });

  it('기존 토픽의 파티션 수가 다르면 변경하지 않고 mismatched로 보고한다', async () => {
    const admin = new FakeTopicAdmin({ 'a.v1': 1, 'a.v1.retry.30s': 3, 'a.v1.dlq': 6 });

    const result = await ensureTopics(admin, DESIRED);

    expect(result.created).toEqual([]);
    expect(result.mismatched).toEqual([
      { name: 'a.v1', reason: 'expected 3 partitions, found 1' },
      { name: 'a.v1.dlq', reason: 'expected 3 partitions, found 6' },
    ]);
    // 기존 토픽은 절대 변경(재생성)하지 않는다
    expect(admin.createCalls).toEqual([]);
  });

  it('메타데이터가 돌아오지 않은 기존 토픽은 mismatched로 보고한다', async () => {
    const admin = new FakeTopicAdmin({ 'a.v1': 3 });
    admin.hideMetadataFor('a.v1');

    const result = await ensureTopics(admin, [desired('a.v1')]);

    expect(result.mismatched).toEqual([{ name: 'a.v1', reason: 'metadata not returned' }]);
  });

  describe('createTopics가 false를 돌려줄 때 (일부 토픽이 조회와 생성 사이에 이미 만들어짐)', () => {
    it('created는 비우고 다시 확인한 토픽을 desired 순서대로 existing에 담는다', async () => {
      // a.v1만 있고 나머지 둘은 누락으로 보이지만, 생성 시점에는 다른 곳이 이미 만들었다
      const admin = new FakeTopicAdmin({ 'a.v1': 3 });
      admin.createResult = false;

      const result = await ensureTopics(admin, DESIRED);

      expect(result.created).toEqual([]);
      expect(result.existing).toEqual(['a.v1', 'a.v1.retry.30s', 'a.v1.dlq']);
      expect(result.mismatched).toEqual([]);
      expect(admin.createCalls).toHaveLength(1);
    });

    it('existing은 재확인한 토픽이 뒤에 붙지 않고 desired 순서를 유지한다', async () => {
      // 가운데 토픽(retry)만 처음부터 있고, 앞뒤 토픽이 누락 -> 재판정 대상
      const admin = new FakeTopicAdmin({ 'a.v1.retry.30s': 3 });
      admin.createResult = false;

      const result = await ensureTopics(admin, DESIRED);

      expect(result.existing).toEqual(['a.v1', 'a.v1.retry.30s', 'a.v1.dlq']);
      expect(result.created).toEqual([]);
    });

    it('다시 확인했을 때 파티션 수가 다르면 mismatched로 보고한다', async () => {
      const admin = new FakeTopicAdmin({ 'a.v1': 3 });
      admin.createResult = false;
      admin.createConcurrently('a.v1.dlq', 1);

      const result = await ensureTopics(admin, DESIRED);

      expect(result.created).toEqual([]);
      expect(result.existing).toEqual(['a.v1', 'a.v1.retry.30s', 'a.v1.dlq']);
      expect(result.mismatched).toEqual([{ name: 'a.v1.dlq', reason: 'expected 3 partitions, found 1' }]);
    });

    it('메타데이터에 보이지 않는 토픽은 metadata not returned로 보고한다', async () => {
      const admin = new FakeTopicAdmin();
      admin.createResult = false;
      admin.hideMetadataFor('a.v1.retry.30s');

      const result = await ensureTopics(admin, DESIRED);

      expect(result.created).toEqual([]);
      expect(result.existing).toEqual(['a.v1', 'a.v1.retry.30s', 'a.v1.dlq']);
      expect(result.mismatched).toEqual([{ name: 'a.v1.retry.30s', reason: 'metadata not returned' }]);
    });

    it('재확인에 모든 토픽을 요청한다 (기존 토픽과 누락이던 토픽 모두)', async () => {
      const requested: (readonly string[] | undefined)[] = [];
      const admin = new FakeTopicAdmin({ 'a.v1': 3 });
      admin.createResult = false;
      const original = admin.fetchTopicMetadata.bind(admin);
      admin.fetchTopicMetadata = (options) => {
        requested.push(options?.topics);
        return original(options);
      };

      await ensureTopics(admin, DESIRED);

      expect(requested).toHaveLength(1);
      expect([...(requested[0] ?? [])].sort()).toEqual(['a.v1', 'a.v1.dlq', 'a.v1.retry.30s']);
    });

    it('true이면 기존 동작대로 created에 담고 재확인하지 않는다', async () => {
      const admin = new FakeTopicAdmin();

      const result = await ensureTopics(admin, DESIRED);

      expect(result).toEqual({ created: DESIRED.map((topic) => topic.name), existing: [], mismatched: [] });
    });
  });

  it('timeoutMs 옵션을 모든 admin 요청에 전달하고 기본값은 10초다', async () => {
    const custom = new FakeTopicAdmin();
    await ensureTopics(custom, [desired('x.v1')], { timeoutMs: 1234 });
    expect(custom.createCalls[0]?.timeout).toBe(1234);

    const byDefault = new FakeTopicAdmin();
    await ensureTopics(byDefault, [desired('x.v1')]);
    expect(byDefault.createCalls[0]?.timeout).toBe(10_000);
  });

  it('admin 오류는 그대로 전파한다', async () => {
    const failing: TopicAdmin = {
      listTopics: () => Promise.reject(new Error('broker down')),
      createTopics: () => Promise.resolve(true),
      fetchTopicMetadata: () => Promise.resolve([]),
    };
    await expect(ensureTopics(failing, DESIRED)).rejects.toThrow('broker down');
  });
});

describe('findMissingTopics', () => {
  it('누락된 토픽 이름만 돌려주고 생성하지 않는다', async () => {
    const admin = new FakeTopicAdmin({ 'a.v1': 3 });
    const missing = await findMissingTopics(admin, DESIRED);
    expect(missing).toEqual(['a.v1.retry.30s', 'a.v1.dlq']);
    expect(admin.createCalls).toEqual([]);
  });

  it('모두 있으면 빈 배열이다', async () => {
    const admin = new FakeTopicAdmin({ 'a.v1': 3, 'a.v1.retry.30s': 3, 'a.v1.dlq': 3 });
    expect(await findMissingTopics(admin, DESIRED)).toEqual([]);
  });
});
