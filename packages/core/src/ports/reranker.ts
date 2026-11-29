import type { RerankerProvider, Result } from '@lcc/shared';

import type { PortError } from './errors.js';

// 리랭커 포트 (Noop / Onnx / Http). 실패 시 호출자는 1단계 순서로 폴백한다.

export interface RerankCandidate {
  readonly id: string;
  readonly text: string;
}

export interface RerankedItem {
  readonly id: string;
  readonly score: number;
  // 1단계 검색에서의 순위 (0부터)
  readonly originalRank: number;
}

export interface RerankOptions {
  readonly topK: number;
  readonly signal: AbortSignal;
}

export type RerankerHealth =
  | { readonly status: 'up'; readonly latencyMs: number }
  | { readonly status: 'down'; readonly message: string };

export interface Reranker {
  readonly provider: RerankerProvider;
  rerank(
    query: string,
    candidates: readonly RerankCandidate[],
    options: RerankOptions,
  ): Promise<Result<readonly RerankedItem[], PortError>>;
  health(signal: AbortSignal): Promise<RerankerHealth>;
}
