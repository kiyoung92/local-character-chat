import path from 'node:path';

import { loadModelsConfig, parseServerEnv } from '@lcc/adapters';
import type { RawEnv, ServerEnv } from '@lcc/adapters';
import { WORKSPACE_ROOT } from '@lcc/testing';
import type {
  ComponentDown,
  ComponentUp,
  HealthComponents,
  HealthErrorCode,
  ModelsConfig,
  OllamaModelStatus,
  OllamaUp,
} from '@lcc/shared';
import { ModelProfileIdSchema } from '@lcc/shared';
import { pino } from 'pino';
import type { Logger } from 'pino';

import type { ApiRuntimeConfig } from '../src/config/env.module.js';

// api 테스트 공통 헬퍼

export { WORKSPACE_ROOT };

export const TEST_DATABASE_URL = 'postgres://example_user:example_test_password@127.0.0.1:1/lcc_test';

// 존재하지 않는 토크나이저 캐시 경로. 테스트가 개발자 PC의 .cache(수백 MB 토크나이저 로딩)에 의존하지 않고
// 항상 빠르고 결정적인 휴리스틱 추정기로 시작하게 한다 (실제 토크나이저는 adapters의 패리티 테스트가 확인한다).
export const NONEXISTENT_TOKENIZER_CACHE_DIR = '/example/nonexistent-tokenizer-cache';

export function silentLogger(): Logger {
  return pino({ level: 'silent' });
}

// 검증을 통과한 ServerEnv를 만든다 (process.env와 .env는 읽지 않는다)
export function buildEnv(overrides: RawEnv = {}, workspaceRoot: string = WORKSPACE_ROOT): ServerEnv {
  const result = parseServerEnv(
    {
      DATABASE_URL: TEST_DATABASE_URL,
      KAFKA_BROKERS: '127.0.0.1:1',
      OLLAMA_BASE_URL: 'http://127.0.0.1:1',
      NODE_ENV: 'test',
      TOKENIZER_CACHE_DIR: NONEXISTENT_TOKENIZER_CACHE_DIR,
      ...overrides,
    },
    workspaceRoot,
  );
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

// 저장소의 실제 config/models.yaml
export async function loadRealModels(): Promise<ModelsConfig> {
  const result = await loadModelsConfig(path.join(WORKSPACE_ROOT, 'config', 'models.yaml'));
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.value;
}

export async function buildRuntimeConfig(overrides: RawEnv = {}): Promise<ApiRuntimeConfig> {
  return { env: buildEnv(overrides), models: await loadRealModels(), logger: silentLogger() };
}

export function up(latencyMs = 1): ComponentUp {
  return { status: 'up', latencyMs };
}

export function down(code: HealthErrorCode = 'CONNECTION_FAILED', message = 'connection failed'): ComponentDown {
  return { status: 'down', latencyMs: 5, error: { code, message } };
}

export function model(
  profileId: string,
  options: { readonly installed: boolean; readonly isDefault: boolean; readonly kind?: 'chat' | 'embed' },
): OllamaModelStatus {
  return {
    profileId: ModelProfileIdSchema.parse(profileId),
    model: profileId,
    kind: options.kind ?? 'chat',
    installed: options.installed,
    isDefault: options.isDefault,
  };
}

// 기본 chat/embed 모델이 모두 설치된 정상 Ollama 상태
export function healthyModels(): OllamaModelStatus[] {
  return [
    model('qwen3-8b', { installed: true, isDefault: true }),
    model('exaone-3.5-7.8b', { installed: false, isDefault: false }),
    model('bge-m3', { installed: true, isDefault: true, kind: 'embed' }),
  ];
}

export function ollamaUp(models: OllamaModelStatus[] = healthyModels()): OllamaUp {
  return { status: 'up', latencyMs: 2, version: '0.0.0-test', models };
}

export function healthyComponents(overrides: Partial<HealthComponents> = {}): HealthComponents {
  return {
    postgres: up(),
    kafka: up(),
    ollama: ollamaUp(),
    reranker: { status: 'disabled', provider: 'noop' },
    imageGenerator: { status: 'disabled', provider: 'mflux' },
    ...overrides,
  };
}
