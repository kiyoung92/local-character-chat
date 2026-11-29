import path from 'node:path';

import type { TokenEstimateMethod } from '@lcc/shared';
import type { Logger } from 'pino';

import { heuristicTokenCounter } from './heuristic-token-counter.js';
import { loadHfTokenCounter } from './hf-token-counter.js';
import { findManifestEntry, TOKENIZER_MANIFEST, tokenizerDirectory } from './manifest.js';
import type { TokenizerManifestEntry } from './manifest.js';

// 부팅 시 한 번 만드는 토큰 추정기. 로컬 토크나이저 파일을 읽지 못하면 휴리스틱으로 대체하고 경고를 한 번 남긴다.
// 런타임에는 네트워크를 쓰지 않는다 (파일은 `make tokenizers`가 미리 내려받는다).

export interface TokenEstimator {
  readonly method: TokenEstimateMethod;
  // 실제 토크나이저 ID. 휴리스틱이면 null
  readonly tokenizerId: string | null;
  count(text: string): number;
}

export interface CreateTokenEstimatorOptions {
  // 절대 경로 (ServerEnv.tokenizerCacheDir)
  readonly cacheDir: string;
  // 경고 로그의 경로를 워크스페이스 기준 상대 경로로 남기기 위한 기준 (절대 경로/홈 경로를 로그에 남기지 않는다)
  readonly workspaceRoot: string;
  // config/models.yaml 프로필의 tokenizer 값 (예: Qwen/Qwen3-8B)
  readonly tokenizerId: string;
  readonly manifest?: readonly TokenizerManifestEntry[];
  readonly logger: Pick<Logger, 'warn'>;
}

export const TOKENIZER_UNAVAILABLE_MESSAGE =
  'tokenizer files unavailable; using heuristic token estimate (run make tokenizers)';

function heuristicEstimator(): TokenEstimator {
  return { method: 'heuristic', tokenizerId: null, count: (text) => heuristicTokenCounter.count(text) };
}

export async function createTokenEstimator(options: CreateTokenEstimatorOptions): Promise<TokenEstimator> {
  const relative = (target: string): string => {
    const value = path.relative(options.workspaceRoot, target);
    return value === '' ? '.' : value;
  };
  const entry = findManifestEntry(options.manifest ?? TOKENIZER_MANIFEST, options.tokenizerId);
  if (entry === undefined) {
    options.logger.warn(
      { tokenizer: options.tokenizerId, dir: relative(options.cacheDir), reason: 'not_in_manifest' },
      TOKENIZER_UNAVAILABLE_MESSAGE,
    );
    return heuristicEstimator();
  }
  const dir = tokenizerDirectory(options.cacheDir, entry);
  const loaded = await loadHfTokenCounter(dir, entry);
  if (!loaded.ok) {
    options.logger.warn(
      { tokenizer: entry.repo, dir: relative(dir), reason: loaded.error.kind, detail: loaded.error.message },
      TOKENIZER_UNAVAILABLE_MESSAGE,
    );
    return heuristicEstimator();
  }
  const counter = loaded.value;
  return { method: 'tokenizer', tokenizerId: counter.modelId, count: (text) => counter.count(text) };
}
