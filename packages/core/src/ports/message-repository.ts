import type { MessageId, MessageRole, MessageStatus, ModelProfileId, Result, SessionId } from '@lcc/shared';

import type { PortError } from './errors.js';

// 메시지 트리 저장소 포트 (로컬: Postgres messages, 프로덕션: ScyllaDB)

export type MessageFeedback = -1 | 1;

export interface MessageRecord {
  readonly id: MessageId;
  readonly sessionId: SessionId;
  readonly parentId: MessageId | null;
  readonly role: MessageRole;
  readonly content: string;
  readonly status: MessageStatus;
  readonly modelProfileId: ModelProfileId | null;
  readonly promptTokens: number | null;
  readonly completionTokens: number | null;
  readonly finishReason: string | null;
  readonly feedback: MessageFeedback | null;
  readonly createdAt: Date;
  readonly editedAt: Date | null;
}

export interface NewMessage {
  readonly id: MessageId;
  readonly sessionId: SessionId;
  readonly parentId: MessageId | null;
  readonly role: MessageRole;
  readonly content: string;
  readonly status: MessageStatus;
  readonly modelProfileId: ModelProfileId | null;
}

export interface MessageStatusUpdate {
  readonly status: MessageStatus;
  readonly content?: string;
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly finishReason?: string;
}

export interface ActivePathOptions {
  // 이 메시지보다 앞선 메시지만 (페이지네이션)
  readonly before?: MessageId;
  readonly limit: number;
  readonly signal: AbortSignal;
}

export interface MessageRepository {
  // 활성 leaf에서 루트 방향으로 따라간 경로를 오래된 순으로 반환한다
  getActivePath(sessionId: SessionId, options: ActivePathOptions): Promise<Result<readonly MessageRecord[], PortError>>;
  insert(message: NewMessage, signal: AbortSignal): Promise<Result<MessageRecord, PortError>>;
  updateStatus(
    messageId: MessageId,
    update: MessageStatusUpdate,
    signal: AbortSignal,
  ): Promise<Result<MessageRecord, PortError>>;
  // 같은 부모를 가진 형제 메시지 (분기 목록)
  getSiblings(messageId: MessageId, signal: AbortSignal): Promise<Result<readonly MessageRecord[], PortError>>;
}
