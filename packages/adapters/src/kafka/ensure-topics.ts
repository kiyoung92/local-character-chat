import type { DesiredTopic } from '../config/topics-config.js';

// 원하는 토픽 중 없는 것만 생성한다. 기존 토픽은 절대 변경하지 않고, 파티션 수가 다르면 mismatched로 보고한다.

// 테스트에서 가짜 구현을 쓰기 쉽도록 필요한 admin 메서드만 정의한다 (KafkaJS.Admin이 만족한다)
export interface TopicAdmin {
  listTopics(options?: { timeout?: number }): Promise<string[]>;
  createTopics(options: {
    timeout?: number;
    topics: {
      topic: string;
      numPartitions?: number;
      replicationFactor?: number;
      configEntries?: { name: string; value: string }[];
    }[];
  }): Promise<boolean>;
  fetchTopicMetadata(options?: {
    topics?: string[];
    timeout?: number;
  }): Promise<{ name: string; partitions: readonly unknown[] }[]>;
}

export interface TopicMismatch {
  readonly name: string;
  readonly reason: string;
}

export interface EnsureTopicsResult {
  readonly created: readonly string[];
  readonly existing: readonly string[];
  readonly mismatched: readonly TopicMismatch[];
}

export interface EnsureTopicsOptions {
  // 각 admin 요청 제한 시간 (ms)
  readonly timeoutMs?: number;
}

export async function ensureTopics(
  admin: TopicAdmin,
  desired: readonly DesiredTopic[],
  options: EnsureTopicsOptions = {},
): Promise<EnsureTopicsResult> {
  const timeout = options.timeoutMs ?? 10_000;
  const present = new Set(await admin.listTopics({ timeout }));

  const missing = desired.filter((topic) => !present.has(topic.name));
  const existing = desired.filter((topic) => present.has(topic.name));

  let created: readonly DesiredTopic[] = missing;
  if (missing.length > 0) {
    const allCreated = await admin.createTopics({
      timeout,
      topics: missing.map((topic) => ({
        topic: topic.name,
        numPartitions: topic.partitions,
        replicationFactor: topic.replicationFactor,
        configEntries: topic.configEntries.map((entry) => ({ name: entry.name, value: entry.value })),
      })),
    });
    // false: 일부 토픽이 목록 조회와 생성 사이에 이미 만들어졌다 (동시 실행 등, TOPIC_ALREADY_EXISTS).
    // 어느 것이 우리 생성분인지 알 수 없으므로 생성했다고 단정하지 않고 기존 토픽처럼 메타데이터로 다시 판정한다.
    if (!allCreated) {
      created = [];
      existing.push(...missing);
    }
  }

  const mismatched: TopicMismatch[] = [];
  if (existing.length > 0) {
    const metadata = await admin.fetchTopicMetadata({ topics: existing.map((topic) => topic.name), timeout });
    const partitionsByName = new Map(metadata.map((topic) => [topic.name, topic.partitions.length]));
    for (const topic of existing) {
      const actual = partitionsByName.get(topic.name);
      if (actual === undefined) {
        mismatched.push({ name: topic.name, reason: 'metadata not returned' });
      } else if (actual !== topic.partitions) {
        mismatched.push({
          name: topic.name,
          reason: `expected ${String(topic.partitions)} partitions, found ${String(actual)}`,
        });
      }
    }
  }

  // existing은 desired 순서를 유지한다 (재판정된 토픽이 뒤에 붙지 않게)
  const existingNames = new Set(existing.map((topic) => topic.name));
  return {
    created: created.map((topic) => topic.name),
    existing: desired.filter((topic) => existingNames.has(topic.name)).map((topic) => topic.name),
    mismatched,
  };
}

// 누락 토픽 이름만 확인한다 (worker 부팅 시 경고용, 생성하지 않음)
export async function findMissingTopics(
  admin: Pick<TopicAdmin, 'listTopics'>,
  desired: readonly DesiredTopic[],
  options: EnsureTopicsOptions = {},
): Promise<readonly string[]> {
  const present = new Set(await admin.listTopics({ timeout: options.timeoutMs ?? 10_000 }));
  return desired.filter((topic) => !present.has(topic.name)).map((topic) => topic.name);
}
