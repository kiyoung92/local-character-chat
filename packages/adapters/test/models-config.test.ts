import { writeFile } from 'node:fs/promises';
import path from 'node:path';

import { ModelProfileIdSchema } from '@lcc/shared';
import type { ModelsConfig } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import {
  defaultImageProfile,
  defaultOllamaProfileIds,
  findProfile,
  loadModelsConfig,
  ollamaProfiles,
  selectableChatProfile,
} from '../src/index.js';
import { WORKSPACE_ROOT, makeTempDir, registerTempDirCleanup } from './support.js';

registerTempDirCleanup();

const REAL_MODELS_YAML = path.join(WORKSPACE_ROOT, 'config', 'models.yaml');

async function loadReal(): Promise<ModelsConfig> {
  const result = await loadModelsConfig(REAL_MODELS_YAML);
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

describe('실제 config/models.yaml (설정과 스키마의 드리프트 방지)', () => {
  it('스키마 검증을 통과한다', async () => {
    const result = await loadModelsConfig(REAL_MODELS_YAML);
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
  });

  it('설계 §3의 기본 프로필과 7개 프로필을 가진다', async () => {
    const config = await loadReal();
    expect(config.defaults).toEqual({
      chat: 'qwen3-8b',
      summarize: 'qwen3-8b',
      embed: 'bge-m3',
      image: 'flux2-klein-4b',
    });
    expect(config.profiles.map((profile) => profile.id)).toEqual([
      'qwen3-8b',
      'exaone-3.5-7.8b',
      'mistral-nemo-12b',
      'gemma3-12b',
      'qwen3-4b',
      'bge-m3',
      'flux2-klein-4b',
    ]);
  });

  it('기본 채팅 프로필은 qwen3:8b이며 num_ctx 16384, think=false다', async () => {
    const config = await loadReal();
    const profile = findProfile(config, ModelProfileIdSchema.parse('qwen3-8b'));
    expect(profile?.kind).toBe('chat');
    if (profile?.kind === 'chat') {
      expect(profile.model).toBe('qwen3:8b');
      expect(profile.num_ctx).toBe(16_384);
      expect(profile.options.think).toBe(false);
      expect(profile.commercial_use).toBe(true);
    }
  });

  it('임베딩 프로필은 bge-m3, 1024차원이다 (DB vector(1024)와 일치)', async () => {
    const config = await loadReal();
    const profile = findProfile(config, config.defaults.embed);
    expect(profile).toMatchObject({ kind: 'embed', model: 'bge-m3', dim: 1024 });
  });

  it('이미지 프로필은 mflux 실행 파일과 인자 배열, 300초 타임아웃을 가진다', async () => {
    const config = await loadReal();
    const profile = defaultImageProfile(config);
    expect(profile).toMatchObject({
      provider: 'mflux',
      executable: 'tools/image-gen/.venv/bin/mflux-generate-flux2',
      timeout_ms: 300_000,
    });
    expect(profile?.args).toEqual([
      '--model',
      'flux2-klein-4b',
      '--quantize',
      '4',
      '--steps',
      '4',
      '--width',
      '768',
      '--height',
      '768',
    ]);
  });

  it('Ollama 프로필(채팅 5 + 임베딩 1)만 순서대로 고른다', async () => {
    const config = await loadReal();
    expect(ollamaProfiles(config).map((profile) => profile.id)).toEqual([
      'qwen3-8b',
      'exaone-3.5-7.8b',
      'mistral-nemo-12b',
      'gemma3-12b',
      'qwen3-4b',
      'bge-m3',
    ]);
  });

  it('기본 Ollama 프로필 ID 집합은 chat, summarize, embed 기본값이다', async () => {
    const config = await loadReal();
    expect([...defaultOllamaProfileIds(config)].sort()).toEqual(['bge-m3', 'qwen3-8b']);
  });

  it('상업적 사용이 불가한 프로필은 라이선스를 명시한다', async () => {
    const config = await loadReal();
    for (const profile of config.profiles) {
      if (profile.kind === 'chat' && !profile.commercial_use) {
        expect(profile.license).not.toBe('');
      }
    }
  });
});

describe('findProfile / defaultImageProfile', () => {
  it('없는 ID는 undefined를 돌려준다', async () => {
    const config = await loadReal();
    expect(findProfile(config, ModelProfileIdSchema.parse('does-not-exist'))).toBeUndefined();
  });
});

describe('loadModelsConfig: 실패 경로 (AC14)', () => {
  const MINIMAL_PROFILES = `
profiles:
  - id: qwen3-8b
    kind: chat
    provider: ollama
    model: qwen3:8b
    purposes: [chat, summarize]
    num_ctx: 16384
    options: { think: false, temperature: 0.8, top_p: 0.9, top_k: 20, repeat_penalty: 1.05 }
    tokenizer: Qwen/Qwen3-8B
    license: Apache-2.0
    commercial_use: true
  - id: bge-m3
    kind: embed
    provider: ollama
    model: bge-m3
    dim: 1024
  - id: flux2-klein-4b
    kind: image
    provider: mflux
    executable: tools/image-gen/.venv/bin/mflux-generate-flux2
    args: []
    timeout_ms: 300000
`;

  it('기본값이 알 수 없는 프로필을 가리키면 파일 경로와 필드 경로를 담은 오류를 돌려준다', async () => {
    const file = await writeTemp(
      'models.yaml',
      `defaults: { chat: ghost-model, summarize: qwen3-8b, embed: bge-m3, image: flux2-klein-4b }\n${MINIMAL_PROFILES}`,
    );

    const result = await loadModelsConfig(file);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('config_invalid');
      expect(result.error.file).toBe(file);
      expect(result.error.message).toContain(file);
      expect(result.error.message).toContain('defaults.chat');
      expect(result.error.message).toContain('unknown profile "ghost-model"');
    }
  });

  it('프로필 필드가 잘못되면 해당 필드의 경로를 보고한다', async () => {
    const file = await writeTemp(
      'models.yaml',
      `defaults: { chat: qwen3-8b, summarize: qwen3-8b, embed: bge-m3, image: flux2-klein-4b }\n${MINIMAL_PROFILES.replace('num_ctx: 16384', 'num_ctx: 10')}`,
    );

    const result = await loadModelsConfig(file);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('config_invalid');
      expect(result.error.message).toContain('profiles[0].num_ctx');
    }
  });

  it('YAML 문법 오류는 config_invalid_yaml이다', async () => {
    const file = await writeTemp('models.yaml', 'defaults: [unclosed\n  - : :\n');

    const result = await loadModelsConfig(file);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('config_invalid_yaml');
      expect(result.error.message).toContain(file);
    }
  });

  it('파일이 없으면 config_unreadable이며 경로와 사유 코드를 담는다', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'missing.yaml');

    const result = await loadModelsConfig(file);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('config_unreadable');
      expect(result.error.message).toBe(`${file}: cannot read file (ENOENT)`);
    }
  });

  it('빈 파일과 YAML 최상위가 객체가 아닌 경우를 거부한다', async () => {
    const empty = await writeTemp('empty.yaml', '');
    const list = await writeTemp('list.yaml', '- a\n- b\n');

    for (const file of [empty, list]) {
      const result = await loadModelsConfig(file);
      expect(result.ok, file).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe('config_invalid');
      }
    }
  });
});

describe('selectableChatProfile (세션 모델 검증 규칙, AC4)', () => {
  const id = (value: string) => ModelProfileIdSchema.parse(value);

  it('chat 용도가 있는 chat 프로필은 돌려준다 (chat 전용 mistral-nemo-12b 포함)', async () => {
    const config = await loadReal();

    expect(selectableChatProfile(config, id('qwen3-8b'), 'chat')?.id).toBe('qwen3-8b');
    expect(selectableChatProfile(config, id('mistral-nemo-12b'), 'chat')?.id).toBe('mistral-nemo-12b');
    expect(selectableChatProfile(config, id('gemma3-12b'), 'chat')?.id).toBe('gemma3-12b');
  });

  it('실제 레지스트리의 chat 프로필 5개가 모두 chat 용도로 선택 가능하다', async () => {
    const config = await loadReal();
    const chatIds = config.profiles.filter((profile) => profile.kind === 'chat').map((profile) => profile.id);

    expect(chatIds).toHaveLength(5);
    expect(chatIds.filter((profileId) => selectableChatProfile(config, profileId, 'chat') !== undefined)).toEqual(chatIds);
  });

  it('embed 프로필(bge-m3)은 선택할 수 없다', async () => {
    const config = await loadReal();
    expect(selectableChatProfile(config, id('bge-m3'), 'chat')).toBeUndefined();
    expect(selectableChatProfile(config, id('bge-m3'), 'summarize')).toBeUndefined();
  });

  it('image 프로필(flux2-klein-4b)은 선택할 수 없다', async () => {
    const config = await loadReal();
    expect(selectableChatProfile(config, id('flux2-klein-4b'), 'chat')).toBeUndefined();
  });

  it('레지스트리에 없는 ID는 undefined다', async () => {
    const config = await loadReal();
    expect(selectableChatProfile(config, id('nope-1'), 'chat')).toBeUndefined();
  });

  it('summarize 용도가 없는 chat 프로필(mistral-nemo-12b)은 summarize로는 선택할 수 없다', async () => {
    const config = await loadReal();
    expect(selectableChatProfile(config, id('mistral-nemo-12b'), 'summarize')).toBeUndefined();
    expect(selectableChatProfile(config, id('qwen3-8b'), 'summarize')?.id).toBe('qwen3-8b');
  });

  it('chat 프로필이어도 purposes에 chat이 없으면 chat으로 선택할 수 없다', async () => {
    const real = await loadReal();
    const config: ModelsConfig = {
      ...real,
      profiles: real.profiles.map((profile) =>
        profile.id === 'qwen3-4b' && profile.kind === 'chat' ? { ...profile, purposes: ['summarize'] } : profile,
      ),
    };

    expect(selectableChatProfile(config, id('qwen3-4b'), 'chat')).toBeUndefined();
    expect(selectableChatProfile(config, id('qwen3-4b'), 'summarize')?.id).toBe('qwen3-4b');
  });

  it('설치 여부는 보지 않는다: 순수 함수라 Ollama 상태 없이 레지스트리만으로 결정한다', async () => {
    const config = await loadReal();
    // 같은 입력은 항상 같은 프로필 객체(레지스트리 항목)를 돌려준다
    expect(selectableChatProfile(config, id('qwen3-8b'), 'chat')).toBe(findProfile(config, id('qwen3-8b')));
  });
});
