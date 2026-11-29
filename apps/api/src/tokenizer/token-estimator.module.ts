import { Module } from '@nestjs/common';
import { createTokenEstimator, findProfile } from '@lcc/adapters';
import type { ServerEnv, TokenEstimator } from '@lcc/adapters';
import type { ModelsConfig } from '@lcc/shared';
import type { Logger } from 'pino';

import { MODELS_CONFIG, ROOT_LOGGER, SERVER_ENV } from '../config/env.module.js';

export const TOKEN_ESTIMATOR = Symbol('TOKEN_ESTIMATOR');

// 기본 chat 프로필(config/models.yaml defaults.chat)의 토크나이저를 부팅 시 한 번 로드한다 (요청마다 읽지 않는다).
// 로컬 파일이 없거나 검증에 실패하면 휴리스틱 추정으로 대체하고 경고를 한 번 남긴다. 네트워크는 쓰지 않는다.
@Module({
  providers: [
    {
      provide: TOKEN_ESTIMATOR,
      inject: [SERVER_ENV, MODELS_CONFIG, ROOT_LOGGER],
      useFactory: async (env: ServerEnv, models: ModelsConfig, rootLogger: Logger): Promise<TokenEstimator> => {
        const profile = findProfile(models, models.defaults.chat);
        if (profile?.kind !== 'chat') {
          // ModelsConfigSchema가 보장하는 불변식
          throw new Error('default chat profile is not a chat profile');
        }
        const logger = rootLogger.child({ context: 'TokenEstimator' });
        const startedAt = performance.now();
        const estimator = await createTokenEstimator({
          cacheDir: env.tokenizerCacheDir,
          workspaceRoot: env.workspaceRoot,
          tokenizerId: profile.tokenizer,
          logger,
        });
        logger.info(
          {
            method: estimator.method,
            tokenizer: estimator.tokenizerId,
            loadMs: Math.round(performance.now() - startedAt),
          },
          'token estimator ready',
        );
        return estimator;
      },
    },
  ],
  exports: [TOKEN_ESTIMATOR],
})
export class TokenEstimatorModule {}
