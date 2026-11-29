import { Inject, Injectable } from '@nestjs/common';
import { defaultOllamaProfileIds, normalizeModelTag, ollamaProfiles, OllamaHttpClient } from '@lcc/adapters';
import type { OllamaClientError, ServerEnv } from '@lcc/adapters';
import { assertNever } from '@lcc/shared';
import type { HealthErrorCode, ModelsConfig, OllamaHealth, OllamaModelStatus } from '@lcc/shared';

import { MODELS_CONFIG, SERVER_ENV } from '../../config/env.module.js';
import type { OllamaProbePort } from './component-probe.js';
import { down, elapsedSince } from './component-probe.js';

export const OLLAMA_HTTP_CLIENT = Symbol('OLLAMA_HTTP_CLIENT');

export function ollamaErrorCode(error: OllamaClientError): HealthErrorCode {
  switch (error.kind) {
    case 'timeout':
    case 'aborted':
      return 'TIMEOUT';
    case 'connection':
      return 'CONNECTION_FAILED';
    case 'http_status':
    case 'invalid_response':
      return 'INVALID_RESPONSE';
    default:
      return assertNever(error.kind);
  }
}

// models.yaml의 Ollama 프로필과 설치된 태그를 대조한다
export function compareModels(config: ModelsConfig, installedTags: readonly string[]): OllamaModelStatus[] {
  const installed = new Set(installedTags.map(normalizeModelTag));
  const defaults = defaultOllamaProfileIds(config);
  return ollamaProfiles(config).map((profile) => ({
    profileId: profile.id,
    model: profile.model,
    kind: profile.kind,
    installed: installed.has(normalizeModelTag(profile.model)),
    isDefault: defaults.has(profile.id),
  }));
}

// Ollama: /api/version + /api/tags (병렬)
@Injectable()
export class OllamaProbe implements OllamaProbePort {
  constructor(
    @Inject(OLLAMA_HTTP_CLIENT) private readonly client: OllamaHttpClient,
    @Inject(MODELS_CONFIG) private readonly models: ModelsConfig,
  ) {}

  async check(signal: AbortSignal): Promise<OllamaHealth> {
    const start = performance.now();
    const [version, tags] = await Promise.all([this.client.getVersion(signal), this.client.listTags(signal)]);
    if (!version.ok) {
      return down(ollamaErrorCode(version.error), elapsedSince(start), 'ollama');
    }
    if (!tags.ok) {
      return down(ollamaErrorCode(tags.error), elapsedSince(start), 'ollama');
    }
    return {
      status: 'up',
      latencyMs: elapsedSince(start),
      version: version.value.version,
      models: compareModels(
        this.models,
        tags.value.map((tag) => tag.name),
      ),
    };
  }
}

export const ollamaHttpClientProvider = {
  provide: OLLAMA_HTTP_CLIENT,
  inject: [SERVER_ENV],
  useFactory: (env: ServerEnv): OllamaHttpClient => new OllamaHttpClient(env.ollamaBaseUrl),
};
