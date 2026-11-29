import type { CharacterId, CharacterVersionId, Result } from '@lcc/shared';

import type { PortError } from './errors.js';

// 캐릭터 검색 포트 (로컬: pg_trgm + pgvector, 프로덕션: OpenSearch)

export interface CharacterSearchHit {
  readonly characterId: CharacterId;
  readonly score: number;
}

export interface CharacterSearchOptions {
  readonly limit: number;
  readonly signal: AbortSignal;
}

export interface CharacterSearch {
  search(query: string, options: CharacterSearchOptions): Promise<Result<readonly CharacterSearchHit[], PortError>>;
  // 게시된 버전 기준으로 검색 문서를 갱신한다
  index(versionId: CharacterVersionId, signal: AbortSignal): Promise<Result<void, PortError>>;
}
