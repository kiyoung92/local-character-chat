import { ModelsConfigSchema } from '@lcc/shared';
import type {
  ChatModelProfile,
  ChatProfilePurpose,
  EmbedModelProfile,
  ImageModelProfile,
  ModelProfile,
  ModelProfileId,
  ModelsConfig,
  Result,
} from '@lcc/shared';

import { loadYamlConfig } from './load-yaml.js';
import type { ConfigError } from './load-yaml.js';

export function loadModelsConfig(filePath: string): Promise<Result<ModelsConfig, ConfigError>> {
  return loadYamlConfig(filePath, ModelsConfigSchema);
}

export type OllamaModelProfile = ChatModelProfile | EmbedModelProfile;

export function findProfile(config: ModelsConfig, id: ModelProfileId): ModelProfile | undefined {
  return config.profiles.find((profile) => profile.id === id);
}

// Ollama가 제공하는 프로필(chat, embed)만 순서대로 반환한다
export function ollamaProfiles(config: ModelsConfig): readonly OllamaModelProfile[] {
  return config.profiles.filter((profile): profile is OllamaModelProfile => profile.provider === 'ollama');
}

// 스키마(superRefine)가 기본값의 종류를 보장하지만, 타입 좁히기를 위해 다시 확인한다
export function defaultImageProfile(config: ModelsConfig): ImageModelProfile | undefined {
  const profile = findProfile(config, config.defaults.image);
  return profile?.kind === 'image' ? profile : undefined;
}

// 기본 chat/embed 프로필 ID 집합 (헬스 체크의 isDefault 판정용)
export function defaultOllamaProfileIds(config: ModelsConfig): ReadonlySet<ModelProfileId> {
  return new Set([config.defaults.chat, config.defaults.summarize, config.defaults.embed]);
}

// 세션에서 고를 수 있는 chat 프로필 (kind 'chat'이고 purposes에 purpose가 있을 때만). 설치 여부는 보지 않는다.
export function selectableChatProfile(
  config: ModelsConfig,
  id: ModelProfileId,
  purpose: ChatProfilePurpose,
): ChatModelProfile | undefined {
  const profile = findProfile(config, id);
  return profile?.kind === 'chat' && profile.purposes.includes(purpose) ? profile : undefined;
}
