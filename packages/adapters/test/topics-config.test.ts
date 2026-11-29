import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { TopicsConfig } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import { expandTopics, loadTopicsConfig } from '../src/index.js';
import { WORKSPACE_ROOT, makeTempDir, registerTempDirCleanup } from './support.js';

registerTempDirCleanup();

const REAL_TOPICS_YAML = path.join(WORKSPACE_ROOT, 'config', 'topics.yaml');

async function loadReal(): Promise<TopicsConfig> {
  const result = await loadTopicsConfig(REAL_TOPICS_YAML);
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

async function writeTemp(name: string, content: string): Promise<string> {
  const dir = await makeTempDir();
  const file = path.join(dir, name);
  await writeFile(file, content);
  return file;
}

const SEVEN_TOPICS = [
  'chat.message.v1',
  'chat.session.v1',
  'memory.summarize.urgent.v1',
  'memory.summary.v1',
  'character.version.v1',
  'image.generate.v1',
  'llm.call.v1',
];

describe('실제 config/topics.yaml (설정과 스키마의 드리프트 방지)', () => {
  it('스키마 검증을 통과하고 설계 §10의 7개 토픽을 가진다', async () => {
    const config = await loadReal();
    expect(config.topics.map((topic) => topic.name)).toEqual(SEVEN_TOPICS);
    expect(config.defaults).toEqual({ partitions: 3, replication_factor: 1, retention_ms: 604_800_000 });
    expect(config.dlq_retention_ms).toBe(2_592_000_000);
    expect(config.retry_tiers).toEqual(['30s', '5m']);
  });

  it('확장하면 정확히 28개 토픽이 된다 (7 x [base, retry.30s, retry.5m, dlq])', async () => {
    const desired = expandTopics(await loadReal());
    expect(desired).toHaveLength(28);
    expect(new Set(desired.map((topic) => topic.name)).size).toBe(28);
  });

  it('모든 토픽이 파티션 3, 복제 계수 1이다', async () => {
    for (const topic of expandTopics(await loadReal())) {
      expect(topic.partitions, topic.name).toBe(3);
      expect(topic.replicationFactor, topic.name).toBe(1);
    }
  });

  it('보존 기간은 일반/재시도 7일, *.dlq 30일이다', async () => {
    for (const topic of expandTopics(await loadReal())) {
      const expected = topic.name.endsWith('.dlq') ? '2592000000' : '604800000';
      expect(topic.configEntries, topic.name).toEqual([{ name: 'retention.ms', value: expected }]);
    }
  });

  it('각 기본 토픽에서 retry 두 단계와 dlq 이름이 만들어진다', async () => {
    const names = expandTopics(await loadReal()).map((topic) => topic.name);
    for (const base of SEVEN_TOPICS) {
      expect(names).toContain(base);
      expect(names).toContain(`${base}.retry.30s`);
      expect(names).toContain(`${base}.retry.5m`);
      expect(names).toContain(`${base}.dlq`);
    }
  });
});

describe('expandTopics', () => {
  it('retry_tiers가 비어 있으면 base + dlq만 만든다', () => {
    const config: TopicsConfig = {
      defaults: { partitions: 1, replication_factor: 1, retention_ms: 1000 },
      dlq_retention_ms: 5000,
      retry_tiers: [],
      topics: [{ name: 'a.v1', key: 'k', events: ['x'], consumers: [] }],
    };
    expect(expandTopics(config)).toEqual([
      { name: 'a.v1', partitions: 1, replicationFactor: 1, configEntries: [{ name: 'retention.ms', value: '1000' }] },
      { name: 'a.v1.dlq', partitions: 1, replicationFactor: 1, configEntries: [{ name: 'retention.ms', value: '5000' }] },
    ]);
  });
});

describe('loadTopicsConfig: 실패 경로 (AC14)', () => {
  it('토픽 이름 형식이 틀리면 파일 경로와 필드 경로를 담은 오류를 돌려준다', async () => {
    const file = await writeTemp(
      'topics.yaml',
      `defaults: { partitions: 3, replication_factor: 1, retention_ms: 1000 }
dlq_retention_ms: 5000
retry_tiers: []
topics:
  - { name: Bad_Topic, key: k, events: [created], consumers: [] }
`,
    );

    const result = await loadTopicsConfig(file);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('config_invalid');
      expect(result.error.message).toContain(file);
      expect(result.error.message).toContain('topics[0].name');
    }
  });

  it('토픽 이름이 중복되면 중복 항목 경로를 보고한다', async () => {
    const file = await writeTemp(
      'topics.yaml',
      `defaults: { partitions: 3, replication_factor: 1, retention_ms: 1000 }
dlq_retention_ms: 5000
retry_tiers: [30s]
topics:
  - { name: a.v1, key: k, events: [created], consumers: [] }
  - { name: a.v1, key: k, events: [created], consumers: [] }
`,
    );

    const result = await loadTopicsConfig(file);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toContain('topics[1].name');
      expect(result.error.message).toContain('duplicate topic name "a.v1"');
    }
  });

  it('필수 필드가 빠졌거나 파일이 없으면 각각 config_invalid, config_unreadable이다', async () => {
    const missingField = await writeTemp('topics.yaml', 'defaults: { partitions: 3 }\n');
    const invalid = await loadTopicsConfig(missingField);
    expect(invalid.ok ? 'ok' : invalid.error.kind).toBe('config_invalid');

    const dir = await makeTempDir();
    const missing = await loadTopicsConfig(path.join(dir, 'nope.yaml'));
    expect(missing.ok ? 'ok' : missing.error.kind).toBe('config_unreadable');
  });
});
