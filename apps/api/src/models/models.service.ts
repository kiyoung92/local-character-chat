import { Inject, Injectable, Logger } from '@nestjs/common';
import { findProfile, OperationTimeoutError, withTimeout } from '@lcc/adapters';
import type { OllamaHttpClient, OllamaTag, ServerEnv } from '@lcc/adapters';
import type { ChatProfilePurpose, ModelListItem, ModelListResponse, ModelsConfig } from '@lcc/shared';

import { MODELS_CONFIG, SERVER_ENV } from '../config/env.module.js';
import { compareModels } from '../health/probes/ollama.probe.js';
import { OLLAMA_HTTP_CLIENT } from '../infra/ollama.module.js';

// 클라이언트가 제한 시간 신호를 지키지 못할 때를 대비한 여유 시간 (HealthService와 같은 값)
const LIST_TAGS_GRACE_MS = 250;

// GET /api/models: 레지스트리(config/models.yaml)의 Ollama 프로필 + 설치 여부.
// Ollama에는 /api/tags만 요청하고 HEALTH_TIMEOUT_MS로 제한한다. 실패/시간 초과여도 200이며 installed는 null이다.
@Injectable()
export class ModelsService {
  private readonly logger = new Logger(ModelsService.name);

  constructor(
    @Inject(OLLAMA_HTTP_CLIENT) private readonly client: OllamaHttpClient,
    @Inject(MODELS_CONFIG) private readonly models: ModelsConfig,
    @Inject(SERVER_ENV) private readonly env: ServerEnv,
  ) {}

  async list(): Promise<ModelListResponse> {
    const tags = await this.installedTags();
    const statuses = compareModels(
      this.models,
      (tags ?? []).map((tag) => tag.name),
    );
    const items = statuses.map(
      (status): ModelListItem => ({
        profileId: status.profileId,
        model: status.model,
        kind: status.kind,
        purposes: this.purposesOf(status.profileId),
        installed: tags === undefined ? null : status.installed,
        isDefault: status.isDefault,
      }),
    );
    return {
      ollama: { status: tags === undefined ? 'down' : 'up' },
      defaultChatProfileId: this.models.defaults.chat,
      items,
    };
  }

  // 설치된 태그 목록. Ollama에 연결할 수 없거나 제한 시간을 넘기면 undefined
  private async installedTags(): Promise<readonly OllamaTag[] | undefined> {
    const timeoutMs = this.env.healthTimeoutMs;
    try {
      const result = await withTimeout(
        this.client.listTags(AbortSignal.timeout(timeoutMs)),
        timeoutMs + LIST_TAGS_GRACE_MS,
      );
      if (!result.ok) {
        // 오류 종류만 남긴다 (URL/응답 본문 미포함)
        this.logger.debug({ error: result.error.kind }, 'ollama tags unavailable');
        return undefined;
      }
      return result.value;
    } catch (error: unknown) {
      const kind = error instanceof OperationTimeoutError ? 'timeout' : error instanceof Error ? error.name : 'unknown';
      this.logger.debug({ error: kind }, 'ollama tags unavailable');
      return undefined;
    }
  }

  // chat 프로필의 용도 (embed는 [])
  private purposesOf(profileId: ModelListItem['profileId']): readonly ChatProfilePurpose[] {
    const profile = findProfile(this.models, profileId);
    return profile?.kind === 'chat' ? [...profile.purposes] : [];
  }
}
