import { describe, expect, it } from 'vitest';

import {
  ChatModelProfileSchema,
  ImageModelProfileSchema,
  ModelsConfigSchema,
  TOPIC_NAME_PATTERN,
  TopicsConfigSchema,
} from '../src/index.js';

type Json = Record<string, unknown>;

function chatProfile(overrides: Json = {}): Json {
  return {
    id: 'qwen3-8b',
    kind: 'chat',
    provider: 'ollama',
    model: 'qwen3:8b',
    purposes: ['chat', 'summarize'],
    num_ctx: 16_384,
    options: { think: false, temperature: 0.8, top_p: 0.9, top_k: 20, repeat_penalty: 1.05 },
    tokenizer: 'Qwen/Qwen3-8B',
    license: 'Apache-2.0',
    commercial_use: true,
    ...overrides,
  };
}

function embedProfile(overrides: Json = {}): Json {
  return { id: 'bge-m3', kind: 'embed', provider: 'ollama', model: 'bge-m3', dim: 1024, ...overrides };
}

function imageProfile(overrides: Json = {}): Json {
  return {
    id: 'flux2-klein-4b',
    kind: 'image',
    provider: 'mflux',
    executable: 'tools/image-gen/.venv/bin/mflux-generate-flux2',
    args: ['--model', 'flux2-klein-4b'],
    timeout_ms: 300_000,
    ...overrides,
  };
}

function modelsConfig(overrides: Json = {}): Json {
  return {
    defaults: { chat: 'qwen3-8b', summarize: 'qwen3-8b', embed: 'bge-m3', image: 'flux2-klein-4b' },
    profiles: [chatProfile(), embedProfile(), imageProfile()],
    ...overrides,
  };
}

function issuePaths(result: { readonly success: boolean; readonly error?: { readonly issues: readonly { readonly path: readonly PropertyKey[] }[] } }): string[] {
  return (result.error?.issues ?? []).map((issue) => issue.path.map(String).join('.'));
}

describe('ModelsConfigSchema', () => {
  it('올바른 설정을 받아들인다', () => {
    expect(ModelsConfigSchema.safeParse(modelsConfig()).success).toBe(true);
  });

  it('기본값이 존재하지 않는 프로필을 가리키면 defaults 경로로 보고한다', () => {
    const result = ModelsConfigSchema.safeParse(
      modelsConfig({ defaults: { chat: 'missing', summarize: 'qwen3-8b', embed: 'bge-m3', image: 'flux2-klein-4b' } }),
    );
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toEqual(['defaults.chat']);
    expect(result.error?.issues[0]?.message).toContain('unknown profile "missing"');
  });

  it('기본값 프로필의 종류가 맞지 않으면 거부한다', () => {
    const result = ModelsConfigSchema.safeParse(
      modelsConfig({ defaults: { chat: 'bge-m3', summarize: 'qwen3-8b', embed: 'bge-m3', image: 'flux2-klein-4b' } }),
    );
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toEqual(['defaults.chat']);
    expect(result.error?.issues[0]?.message).toContain('kind chat');
  });

  it('summarize 기본값이 summarize 용도를 갖지 않으면 거부한다', () => {
    const result = ModelsConfigSchema.safeParse(
      modelsConfig({ profiles: [chatProfile({ purposes: ['chat'] }), embedProfile(), imageProfile()] }),
    );
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toEqual(['defaults.summarize']);
    expect(result.error?.issues[0]?.message).toContain('purpose "summarize"');
  });

  it('프로필 ID 중복을 거부한다', () => {
    const result = ModelsConfigSchema.safeParse(
      modelsConfig({ profiles: [chatProfile(), chatProfile(), embedProfile(), imageProfile()] }),
    );
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain('profiles.1.id');
  });

  it('프로필이 비어 있으면 거부한다', () => {
    expect(ModelsConfigSchema.safeParse(modelsConfig({ profiles: [] })).success).toBe(false);
  });

  it('알 수 없는 키(오타)를 최상위와 프로필 안에서 모두 거부한다', () => {
    expect(ModelsConfigSchema.safeParse(modelsConfig({ extra: 1 })).success).toBe(false);
    expect(
      ModelsConfigSchema.safeParse(modelsConfig({ profiles: [chatProfile({ num_ctxx: 1 }), embedProfile(), imageProfile()] })).success,
    ).toBe(false);
  });

  it('defaults의 항목이 빠지면 거부한다', () => {
    expect(
      ModelsConfigSchema.safeParse(modelsConfig({ defaults: { chat: 'qwen3-8b', summarize: 'qwen3-8b', embed: 'bge-m3' } })).success,
    ).toBe(false);
  });
});

describe('ChatModelProfileSchema', () => {
  it('생성 옵션의 범위를 검증한다', () => {
    const baseOptions = { think: false, temperature: 0.8, top_p: 0.9, top_k: 20, repeat_penalty: 1.05 };
    const withOptions = (options: Json): Json => chatProfile({ options: { ...baseOptions, ...options } });
    expect(ChatModelProfileSchema.safeParse(withOptions({ temperature: 2.5 })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(withOptions({ temperature: -0.1 })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(withOptions({ top_p: 0 })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(withOptions({ top_p: 1.1 })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(withOptions({ top_k: 0 })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(withOptions({ repeat_penalty: 0 })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(withOptions({ top_p: 1 })).success).toBe(true);
  });

  it('think는 선택이다', () => {
    const options = { temperature: 0.8, top_p: 0.9, top_k: 20, repeat_penalty: 1.05 };
    expect(ChatModelProfileSchema.safeParse(chatProfile({ options })).success).toBe(true);
  });

  it('num_ctx 범위, 용도, provider를 검증한다', () => {
    expect(ChatModelProfileSchema.safeParse(chatProfile({ num_ctx: 100 })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(chatProfile({ num_ctx: 8192.5 })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(chatProfile({ purposes: [] })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(chatProfile({ purposes: ['embed'] })).success).toBe(false);
    expect(ChatModelProfileSchema.safeParse(chatProfile({ provider: 'openai' })).success).toBe(false);
  });
});

describe('ImageModelProfileSchema', () => {
  it('올바른 프로필을 받아들인다', () => {
    expect(ImageModelProfileSchema.safeParse(imageProfile()).success).toBe(true);
  });

  it('args와 executable의 NUL 문자를 거부한다', () => {
    expect(ImageModelProfileSchema.safeParse(imageProfile({ args: ['--ok', 'bad\u0000arg'] })).success).toBe(false);
    expect(ImageModelProfileSchema.safeParse(imageProfile({ executable: 'bad\u0000exe' })).success).toBe(false);
    expect(ImageModelProfileSchema.safeParse(imageProfile({ executable: '' })).success).toBe(false);
  });

  it('timeout_ms 범위를 검증한다', () => {
    expect(ImageModelProfileSchema.safeParse(imageProfile({ timeout_ms: 999 })).success).toBe(false);
    expect(ImageModelProfileSchema.safeParse(imageProfile({ timeout_ms: 3_600_001 })).success).toBe(false);
    expect(ImageModelProfileSchema.safeParse(imageProfile({ timeout_ms: 1_000 })).success).toBe(true);
  });
});

function topicsConfig(overrides: Json = {}): Json {
  return {
    defaults: { partitions: 3, replication_factor: 1, retention_ms: 604_800_000 },
    dlq_retention_ms: 2_592_000_000,
    retry_tiers: ['30s', '5m'],
    topics: [{ name: 'chat.message.v1', key: 'session_id', events: ['created'], consumers: ['memory-worker'] }],
    ...overrides,
  };
}

describe('TopicsConfigSchema', () => {
  it('올바른 설정을 받아들인다', () => {
    expect(TopicsConfigSchema.safeParse(topicsConfig()).success).toBe(true);
  });

  it('토픽 이름은 소문자 점 구분 + 버전 접미사 형식이어야 한다', () => {
    for (const name of ['chat.message', 'Chat.message.v1', 'chat message.v1', '.chat.v1', 'chat.v']) {
      expect(TOPIC_NAME_PATTERN.test(name), name).toBe(false);
    }
    for (const name of ['chat.message.v1', 'memory.summarize.urgent.v1', 'a.v10']) {
      expect(TOPIC_NAME_PATTERN.test(name), name).toBe(true);
    }
    const result = TopicsConfigSchema.safeParse(
      topicsConfig({ topics: [{ name: 'chat.message', key: 'k', events: ['created'], consumers: [] }] }),
    );
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toEqual(['topics.0.name']);
  });

  it('토픽 이름 중복을 거부하고 중복된 항목의 경로를 보고한다', () => {
    const topic = { name: 'chat.message.v1', key: 'k', events: ['created'], consumers: [] };
    const result = TopicsConfigSchema.safeParse(topicsConfig({ topics: [topic, topic] }));
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toEqual(['topics.1.name']);
  });

  it('재시도 티어의 형식과 중복을 검증한다', () => {
    expect(TopicsConfigSchema.safeParse(topicsConfig({ retry_tiers: ['30S'] })).success).toBe(false);
    expect(TopicsConfigSchema.safeParse(topicsConfig({ retry_tiers: ['0s'] })).success).toBe(false);
    expect(TopicsConfigSchema.safeParse(topicsConfig({ retry_tiers: ['30'] })).success).toBe(false);
    expect(TopicsConfigSchema.safeParse(topicsConfig({ retry_tiers: [] })).success).toBe(true);
    const duplicate = TopicsConfigSchema.safeParse(topicsConfig({ retry_tiers: ['30s', '30s'] }));
    expect(duplicate.success).toBe(false);
    expect(issuePaths(duplicate)).toEqual(['retry_tiers.1']);
  });

  it('기본값의 범위를 검증한다', () => {
    const withDefaults = (defaults: Json): Json => topicsConfig({ defaults: { partitions: 3, replication_factor: 1, retention_ms: 1, ...defaults } });
    expect(TopicsConfigSchema.safeParse(withDefaults({ partitions: 0 })).success).toBe(false);
    expect(TopicsConfigSchema.safeParse(withDefaults({ replication_factor: 0 })).success).toBe(false);
    expect(TopicsConfigSchema.safeParse(withDefaults({ retention_ms: 0 })).success).toBe(false);
    expect(TopicsConfigSchema.safeParse(topicsConfig({ dlq_retention_ms: 0 })).success).toBe(false);
  });

  it('토픽이 비어 있거나 알 수 없는 키가 있으면 거부한다', () => {
    expect(TopicsConfigSchema.safeParse(topicsConfig({ topics: [] })).success).toBe(false);
    expect(TopicsConfigSchema.safeParse(topicsConfig({ extra: true })).success).toBe(false);
    expect(
      TopicsConfigSchema.safeParse(
        topicsConfig({ topics: [{ name: 'chat.message.v1', key: 'k', events: [], consumers: [] }] }),
      ).success,
    ).toBe(false);
  });
});
