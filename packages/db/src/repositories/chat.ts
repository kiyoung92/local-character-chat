import { and, eq, exists, isNull, sql } from 'drizzle-orm';

import type {
  FinishReason,
  GenerationErrorCode,
  MessageId,
  ModelProfileId,
  SessionId,
  UserId,
} from '@lcc/shared';

import type { Database } from '../client.js';
import { characters, chatSessions, idempotencyKeys, messages } from '../schema/index.js';

// 채팅 전송·생성 결과 저장소 (쓰기 경로). 세션 조회 저장소(sessions.ts)와 분리해 세션 대역(fake)을 작게 유지한다.
//
// 잠금 순서 (모든 경로 공통, 역순 경로 없음):
//   chat_sessions 행 → messages 행(오래된 streaming 리프) → idempotency_keys 유일 항목 → 새 messages 행
// 생성 완료/실패 쓰기는 자기 messages 행만, 세션 PATCH/DELETE는 세션 행만 잠그므로 순환 대기가 없다.
// 단일 api 인스턴스 전제: 생성 중 여부(isGenerationLive)는 프로세스 메모리의 레지스트리가 판단한다.

export interface IdempotencyRecord {
  readonly sessionId: SessionId;
  readonly requestHash: string;
  readonly userMessageId: MessageId;
  readonly assistantMessageId: MessageId;
}

export interface SendMessageData {
  readonly sessionId: SessionId;
  readonly idempotencyKey: string;
  // sha256 소문자 hex
  readonly requestHash: string;
  // 원문 그대로 저장한다 (trim 없음)
  readonly content: string;
  // 미리 발급한 UUIDv7 (user가 assistant보다 먼저 발급되어 시간 순서가 유지된다)
  readonly userMessageId: MessageId;
  readonly assistantMessageId: MessageId;
  // 컨텍스트를 읽은 스냅샷의 활성 리프와 모델. 잠근 뒤의 값과 다르면 leaf_changed
  readonly expectedLeafId: MessageId | null;
  readonly expectedModelProfileId: ModelProfileId;
}

export interface SentMessageIds {
  readonly userMessageId: MessageId;
  readonly assistantMessageId: MessageId;
}

export type SendMessageOutcome =
  | { readonly kind: 'created'; readonly ids: SentMessageIds }
  // 같은 키 + 같은 대화 + 같은 요청 해시: 저장된 ID를 그대로 돌려준다 (쓰기 없음)
  | { readonly kind: 'replayed'; readonly ids: SentMessageIds }
  | { readonly kind: 'key_reused' }
  | { readonly kind: 'generation_in_progress' }
  | { readonly kind: 'leaf_changed' }
  | { readonly kind: 'not_found' };

export interface CompleteGenerationData {
  readonly sessionId: SessionId;
  readonly assistantMessageId: MessageId;
  readonly content: string;
  readonly promptTokens: number | null;
  readonly completionTokens: number;
  readonly finishReason: FinishReason;
}

export interface FailGenerationData {
  readonly sessionId: SessionId;
  readonly assistantMessageId: MessageId;
  // 실패 전까지 받은 부분 응답
  readonly content: string;
  readonly errorCode: GenerationErrorCode;
}

export interface ChatRepository {
  // 트랜잭션 밖 사전 조회 (전송 트랜잭션 안에서 다시 확인한다)
  findIdempotency(owner: UserId, key: string): Promise<IdempotencyRecord | undefined>;
  // 한 트랜잭션: 멱등 키 선점, user 메시지(complete), assistant 메시지(streaming, ''), active_leaf_id, last_active_at
  sendMessage(
    owner: UserId,
    data: SendMessageData,
    isGenerationLive: (assistantMessageId: MessageId) => boolean,
  ): Promise<SendMessageOutcome>;
  // streaming 행만 complete로 바꾼다 (정리된 행을 되살리지 않는다). 바뀐 행이 없으면 false
  completeGeneration(data: CompleteGenerationData): Promise<boolean>;
  // streaming 행만 failed로 바꾼다. 바뀐 행이 없으면 false
  failGeneration(data: FailGenerationData): Promise<boolean>;
  // 부팅 시 남은 streaming 행을 모두 failed(interrupted)로 바꾸고 행 수를 돌려준다 (내용은 저장된 그대로)
  failOrphanedGenerations(): Promise<number>;
}

type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

async function selectIdempotency(
  executor: Executor,
  owner: UserId,
  key: string,
): Promise<IdempotencyRecord | undefined> {
  const [row] = await executor
    .select({
      sessionId: idempotencyKeys.sessionId,
      requestHash: idempotencyKeys.requestHash,
      userMessageId: idempotencyKeys.userMessageId,
      assistantMessageId: idempotencyKeys.assistantMessageId,
    })
    .from(idempotencyKeys)
    .where(and(eq(idempotencyKeys.ownerId, owner), eq(idempotencyKeys.key, key)));
  return row;
}

// 저장된 키와 요청을 비교한다: 같은 대화 + 같은 요청 해시만 재응답
function replayOutcome(record: IdempotencyRecord, data: SendMessageData): SendMessageOutcome {
  if (record.sessionId === data.sessionId && record.requestHash === data.requestHash) {
    return {
      kind: 'replayed',
      ids: { userMessageId: record.userMessageId, assistantMessageId: record.assistantMessageId },
    };
  }
  return { kind: 'key_reused' };
}

export function createChatRepository(db: Database): ChatRepository {
  return {
    async findIdempotency(owner, key) {
      return selectIdempotency(db, owner, key);
    },

    async sendMessage(owner, data, isGenerationLive) {
      // READ COMMITTED: 문장마다 새 스냅샷이라 잠금을 기다린 뒤 커밋된 키/리프가 보인다
      return db.transaction(async (tx): Promise<SendMessageOutcome> => {
        // (1) 보이는 대화 행을 잠근다 (같은 대화의 다른 전송/PATCH/DELETE 뒤에서 기다린다).
        // EXISTS는 characters를 잠그지 않는다 (FOR NO KEY UPDATE는 chat_sessions에만 걸린다)
        const [locked] = await tx
          .select({ activeLeafId: chatSessions.activeLeafId, modelProfileId: chatSessions.modelProfileId })
          .from(chatSessions)
          .where(
            and(
              eq(chatSessions.id, data.sessionId),
              eq(chatSessions.ownerId, owner),
              isNull(chatSessions.deletedAt),
              exists(
                tx
                  .select({ one: sql`1` })
                  .from(characters)
                  .where(and(eq(characters.id, chatSessions.characterId), isNull(characters.deletedAt))),
              ),
            ),
          )
          .for('no key update');
        if (locked === undefined) {
          return { kind: 'not_found' };
        }

        // (2) 권위 있는 멱등 조회 (잠금을 기다리는 동안 커밋된 키도 보인다)
        const existing = await selectIdempotency(tx, owner, data.idempotencyKey);
        if (existing !== undefined) {
          return replayOutcome(existing, data);
        }

        // (3) 리프 상태: 살아 있는 생성이면 409, 주인 없는 streaming 리프면 이 자리에서 failed(interrupted)로 정리한다
        if (locked.activeLeafId !== null) {
          const [leaf] = await tx
            .select({ id: messages.id, status: messages.status })
            .from(messages)
            .where(and(eq(messages.id, locked.activeLeafId), eq(messages.sessionId, data.sessionId)));
          if (leaf?.status === 'streaming') {
            if (isGenerationLive(leaf.id)) {
              return { kind: 'generation_in_progress' };
            }
            await tx
              .update(messages)
              .set({ status: 'failed', errorCode: 'interrupted' })
              .where(
                and(eq(messages.id, leaf.id), eq(messages.sessionId, data.sessionId), eq(messages.status, 'streaming')),
              );
          }
        }

        // (4) 컨텍스트 스냅샷과 비교 (리프/모델이 바뀌었으면 오래된 부모 아래에 쓰지 않는다).
        // 위의 정리 UPDATE만 커밋될 수 있다 (무해)
        if (locked.activeLeafId !== data.expectedLeafId || locked.modelProfileId !== data.expectedModelProfileId) {
          return { kind: 'leaf_changed' };
        }

        // (5) 키 선점. 다른 대화의 같은 키 삽입이 커밋 전이면 여기서 기다린 뒤 0행이 된다
        const claimed = await tx
          .insert(idempotencyKeys)
          .values({
            ownerId: owner,
            key: data.idempotencyKey,
            sessionId: data.sessionId,
            requestHash: data.requestHash,
            userMessageId: data.userMessageId,
            assistantMessageId: data.assistantMessageId,
          })
          .onConflictDoNothing({ target: [idempotencyKeys.ownerId, idempotencyKeys.key] })
          .returning({ key: idempotencyKeys.key });
        if (claimed.length === 0) {
          const winner = await selectIdempotency(tx, owner, data.idempotencyKey);
          if (winner === undefined) {
            // 충돌한 행이 보이지 않음 (삭제됨 등): 다른 요청에 쓰인 키로 본다
            return { kind: 'key_reused' };
          }
          return replayOutcome(winner, data);
        }

        // (6) 메시지와 리프. 순환 FK가 즉시 검사라 메시지를 먼저 넣고 active_leaf_id를 바꾼다
        await tx.insert(messages).values({
          id: data.userMessageId,
          sessionId: data.sessionId,
          parentId: locked.activeLeafId,
          role: 'user',
          content: data.content,
          status: 'complete',
          modelProfileId: null,
        });
        await tx.insert(messages).values({
          id: data.assistantMessageId,
          sessionId: data.sessionId,
          parentId: data.userMessageId,
          role: 'assistant',
          content: '',
          status: 'streaming',
          modelProfileId: data.expectedModelProfileId,
        });
        await tx
          .update(chatSessions)
          .set({ activeLeafId: data.assistantMessageId, lastActiveAt: sql`now()` })
          .where(eq(chatSessions.id, data.sessionId));
        return {
          kind: 'created',
          ids: { userMessageId: data.userMessageId, assistantMessageId: data.assistantMessageId },
        };
      });
    },

    async completeGeneration(data) {
      const updated = await db
        .update(messages)
        .set({
          status: 'complete',
          content: data.content,
          promptTokens: data.promptTokens,
          completionTokens: data.completionTokens,
          finishReason: data.finishReason,
        })
        .where(
          and(
            eq(messages.id, data.assistantMessageId),
            eq(messages.sessionId, data.sessionId),
            eq(messages.status, 'streaming'),
          ),
        )
        .returning({ id: messages.id });
      return updated.length > 0;
    },

    async failGeneration(data) {
      const updated = await db
        .update(messages)
        .set({ status: 'failed', content: data.content, errorCode: data.errorCode })
        .where(
          and(
            eq(messages.id, data.assistantMessageId),
            eq(messages.sessionId, data.sessionId),
            eq(messages.status, 'streaming'),
          ),
        )
        .returning({ id: messages.id });
      return updated.length > 0;
    },

    async failOrphanedGenerations() {
      // messages_streaming_idx 부분 인덱스를 쓴다
      const result = await db
        .update(messages)
        .set({ status: 'failed', errorCode: 'interrupted' })
        .where(eq(messages.status, 'streaming'));
      return result.rowCount ?? 0;
    },
  };
}
