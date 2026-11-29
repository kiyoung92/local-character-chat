import type { Result } from '@lcc/shared';

import type { PortError } from './errors.js';

// 임베딩 포트 (로컬: Ollama /api/embed bge-m3, 프로덕션: TEI)

export interface DimensionMismatchError {
  readonly kind: 'dimension_mismatch';
  readonly message: string;
  readonly expected: number;
  readonly actual: number;
}

export type EmbedError = PortError | DimensionMismatchError;

export interface EmbedOptions {
  readonly model: string;
  readonly signal: AbortSignal;
}

export interface EmbeddingProvider {
  readonly dimensions: number;
  // 입력 순서와 같은 순서로 벡터를 반환한다
  embed(texts: readonly string[], options: EmbedOptions): Promise<Result<readonly (readonly number[])[], EmbedError>>;
}
