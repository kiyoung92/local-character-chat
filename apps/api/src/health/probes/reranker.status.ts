import { Inject, Injectable } from '@nestjs/common';
import type { ServerEnv } from '@lcc/adapters';
import type { OptionalComponentHealth } from '@lcc/shared';

import { SERVER_ENV } from '../../config/env.module.js';
import type { OptionalComponentProbe } from './component-probe.js';

// 리랭커: M6 전까지 항상 disabled. noop이 아닌 값이 설정돼 있으면 안내 문구를 붙인다.
@Injectable()
export class RerankerStatus implements OptionalComponentProbe {
  constructor(@Inject(SERVER_ENV) private readonly env: ServerEnv) {}

  check(): Promise<OptionalComponentHealth> {
    const provider = this.env.reranker;
    return Promise.resolve(
      provider === 'noop'
        ? { status: 'disabled', provider }
        : { status: 'disabled', provider, detail: 'not implemented until M6' },
    );
  }
}
