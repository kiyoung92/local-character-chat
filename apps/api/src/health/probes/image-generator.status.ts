import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';

import { Inject, Injectable } from '@nestjs/common';
import { defaultImageProfile } from '@lcc/adapters';
import type { ServerEnv } from '@lcc/adapters';
import type { ModelsConfig, OptionalComponentHealth } from '@lcc/shared';

import { MODELS_CONFIG, SERVER_ENV } from '../../config/env.module.js';
import type { OptionalComponentProbe } from './component-probe.js';

// 이미지 생성기: 실행 파일이 없으면 not-installed, 있으면 disabled (생성 기능은 M5.5)
@Injectable()
export class ImageGeneratorStatus implements OptionalComponentProbe {
  constructor(
    @Inject(SERVER_ENV) private readonly env: ServerEnv,
    @Inject(MODELS_CONFIG) private readonly models: ModelsConfig,
  ) {}

  async check(): Promise<OptionalComponentHealth> {
    const profile = defaultImageProfile(this.models);
    if (profile === undefined) {
      return { status: 'disabled', provider: 'none', detail: 'no image profile configured' };
    }
    const executable = path.resolve(this.env.workspaceRoot, profile.executable);
    // 응답에는 저장소 기준 상대 경로만 노출한다 (사용자 홈 경로 등 숨김)
    const displayPath = path.relative(this.env.workspaceRoot, executable);
    try {
      await access(executable, constants.X_OK);
    } catch {
      return {
        status: 'not-installed',
        provider: profile.provider,
        detail: `${displayPath} not found; run make setup`,
      };
    }
    return {
      status: 'disabled',
      provider: profile.provider,
      detail: `${displayPath} found; image generation is available from M5.5`,
    };
  }
}
