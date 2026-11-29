import type { ChunkId, MessageId, Result, SessionId } from '@lcc/shared';

import type { PortError } from './errors.js';

// 기억 청크 저장/하이브리드 검색 포트 (로컬: pgvector + pg_trgm, 프로덕션: Qdrant)

export interface MemoryChunkInput {
  readonly id: ChunkId;
  readonly sessionId: SessionId;
  readonly startMessageId: MessageId;
  readonly endMessageId: MessageId;
  readonly text: string;
  readonly embedding: readonly number[];
  readonly embedModel: string;
  readonly branchLeafId: MessageId | null;
}

export interface HybridSearchQuery {
  readonly sessionId: SessionId;
  readonly text: string;
  readonly embedding: readonly number[];
  readonly embedModel: string;
  // 활성 분기 경로에 속한 메시지 범위의 청크만 검색한다
  readonly activePathMessageIds: readonly MessageId[];
  readonly limit: number;
  readonly signal: AbortSignal;
}

export interface ScoredChunk {
  readonly id: ChunkId;
  readonly sessionId: SessionId;
  readonly startMessageId: MessageId;
  readonly endMessageId: MessageId;
  readonly text: string;
  // RRF + 최신성 감쇠 적용 후 점수 (클수록 관련도 높음)
  readonly score: number;
  readonly vectorRank: number | null;
  readonly textRank: number | null;
  readonly createdAt: Date;
}

export interface VectorStore {
  upsertChunks(chunks: readonly MemoryChunkInput[], signal: AbortSignal): Promise<Result<number, PortError>>;
  searchHybrid(query: HybridSearchQuery): Promise<readonly ScoredChunk[]>;
  // 분기/수정 시 messageId 이후 범위를 포함하는 청크를 무효화하고 무효화된 개수를 반환한다
  invalidateFrom(sessionId: SessionId, messageId: MessageId, signal: AbortSignal): Promise<Result<number, PortError>>;
}
