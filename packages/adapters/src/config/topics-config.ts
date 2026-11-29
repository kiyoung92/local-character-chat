import { TopicsConfigSchema } from '@lcc/shared';
import type { Result, TopicsConfig } from '@lcc/shared';

import { loadYamlConfig } from './load-yaml.js';
import type { ConfigError } from './load-yaml.js';

export function loadTopicsConfig(filePath: string): Promise<Result<TopicsConfig, ConfigError>> {
  return loadYamlConfig(filePath, TopicsConfigSchema);
}

export interface TopicConfigEntry {
  readonly name: string;
  readonly value: string;
}

// Kafka에 생성할 토픽 하나의 사양
export interface DesiredTopic {
  readonly name: string;
  readonly partitions: number;
  readonly replicationFactor: number;
  readonly configEntries: readonly TopicConfigEntry[];
}

export const DLQ_SUFFIX = 'dlq';

function topicSpec(config: TopicsConfig, name: string, retentionMs: number): DesiredTopic {
  return {
    name,
    partitions: config.defaults.partitions,
    replicationFactor: config.defaults.replication_factor,
    configEntries: [{ name: 'retention.ms', value: String(retentionMs) }],
  };
}

// 각 토픽을 base + <base>.retry.<tier> (기본 보존) + <base>.dlq (DLQ 보존) 로 확장한다
export function expandTopics(config: TopicsConfig): readonly DesiredTopic[] {
  return config.topics.flatMap((topic) => [
    topicSpec(config, topic.name, config.defaults.retention_ms),
    ...config.retry_tiers.map((tier) => topicSpec(config, `${topic.name}.retry.${tier}`, config.defaults.retention_ms)),
    topicSpec(config, `${topic.name}.${DLQ_SUFFIX}`, config.dlq_retention_ms),
  ]);
}
