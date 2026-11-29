import { z } from 'zod';

// config/topics.yaml 스키마. 각 토픽은 base + retry 티어별 토픽 + .dlq 로 확장된다 (확장은 @lcc/adapters).

// 예: chat.message.v1 (버전 접미사 필수)
export const TOPIC_NAME_PATTERN = /^[a-z][a-z0-9.-]*\.v\d+$/;

// 재시도 지연 티어 (예: 30s, 5m). 토픽 접미사로 쓰이므로 소문자 영숫자만 허용한다.
export const RETRY_TIER_PATTERN = /^[1-9][0-9]*(ms|s|m|h)$/;

const EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;
const CONSUMER_NAME_PATTERN = /^[a-z][a-z0-9-]*$/;

export const TopicDefaultsSchema = z.strictObject({
  partitions: z.int().min(1).max(1_000),
  replication_factor: z.int().min(1).max(32),
  retention_ms: z.int().positive(),
});
export type TopicDefaults = z.infer<typeof TopicDefaultsSchema>;

// key, events, consumers는 문서화 목적 필드다
export const TopicDefinitionSchema = z.strictObject({
  name: z.string().regex(TOPIC_NAME_PATTERN),
  key: z.string().min(1),
  events: z.array(z.string().regex(EVENT_NAME_PATTERN)).min(1),
  consumers: z.array(z.string().regex(CONSUMER_NAME_PATTERN)),
});
export type TopicDefinition = z.infer<typeof TopicDefinitionSchema>;

export const TopicsConfigSchema = z
  .strictObject({
    defaults: TopicDefaultsSchema,
    dlq_retention_ms: z.int().positive(),
    retry_tiers: z.array(z.string().regex(RETRY_TIER_PATTERN)),
    topics: z.array(TopicDefinitionSchema).min(1),
  })
  .superRefine((config, ctx) => {
    const names = new Set<string>();
    config.topics.forEach((topic, index) => {
      if (names.has(topic.name)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate topic name "${topic.name}"`,
          path: ['topics', index, 'name'],
        });
      }
      names.add(topic.name);
    });

    const tiers = new Set<string>();
    config.retry_tiers.forEach((tier, index) => {
      if (tiers.has(tier)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate retry tier "${tier}"`,
          path: ['retry_tiers', index],
        });
      }
      tiers.add(tier);
    });
  });
export type TopicsConfig = z.infer<typeof TopicsConfigSchema>;
