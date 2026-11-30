import { and, asc, eq, exists, isNull, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';

import {
  CharacterLangSchema,
  err,
  FinishReasonSchema,
  GenerationErrorCodeSchema,
  MessageIdSchema,
  MessageRoleSchema,
  MessageStatusSchema,
  ModelProfileIdSchema,
  newMessageId,
  ok,
  SESSION_MESSAGE_PREVIEW_LENGTH,
} from '@lcc/shared';
import type {
  CharacterId,
  CharacterLang,
  CharacterVersionId,
  FinishReason,
  GenerationErrorCode,
  MessageId,
  MessageRole,
  MessageStatus,
  ModelProfileId,
  PersonaId,
  Result,
  SessionId,
  UserId,
} from '@lcc/shared';

import type { Database } from '../client.js';
import { characters, characterVersions, chatSessions, messages, personas } from '../schema/index.js';

// 대화(세션) 저장소. 모든 조회/변경은 owner로 스코프하며, 삭제는 soft delete(deleted_at)다.
// 보이는 대화 = chat_sessions.deleted_at IS NULL 이고 캐릭터도 삭제되지 않은 대화 (ADR-028).
// 목록/조회/메시지/수정/삭제의 대상 조회가 모두 이 조건을 쓴다.
// - 생성: 캐릭터 → (페르소나) 순서로 단일 테이블 FOR SHARE 잠금을 잡고, 버전은 별도 문장으로 읽는다 (ADR-026)
// - 첫 인사는 원문 그대로 첫 메시지로 저장한다 ({{char}}/{{user}} 치환은 표시 시점)

export interface SessionCharacterRefRecord {
  readonly id: CharacterId;
  readonly name: string;
}

export interface SessionCharacterVersionRefRecord {
  readonly id: CharacterVersionId;
  readonly versionNo: number;
  readonly lang: CharacterLang;
}

export interface SessionPersonaRefRecord {
  readonly id: PersonaId;
  readonly name: string;
}

export interface SessionRecord {
  readonly id: SessionId;
  readonly title: string;
  readonly greetingIndex: number;
  readonly modelProfileId: ModelProfileId;
  readonly lastActiveAt: Date;
  readonly createdAt: Date;
  readonly character: SessionCharacterRefRecord;
  readonly characterVersion: SessionCharacterVersionRefRecord;
  // 페르소나 없음 또는 삭제된 페르소나 → null
  readonly persona: SessionPersonaRefRecord | null;
}

export interface SessionSummaryRecord {
  readonly id: SessionId;
  readonly title: string;
  readonly modelProfileId: ModelProfileId;
  readonly lastActiveAt: Date;
  readonly createdAt: Date;
  readonly character: SessionCharacterRefRecord;
  readonly characterVersion: SessionCharacterVersionRefRecord;
  readonly persona: SessionPersonaRefRecord | null;
  // 활성 경로 마지막 메시지 원문의 앞 SESSION_MESSAGE_PREVIEW_LENGTH자 (Postgres left(), 문자 단위). 없으면 null
  readonly lastMessagePreview: string | null;
}

export interface SessionMessageRecord {
  readonly id: MessageId;
  readonly parentId: MessageId | null;
  readonly role: MessageRole;
  readonly content: string;
  readonly status: MessageStatus;
  readonly modelProfileId: ModelProfileId | null;
  // 완료된 응답의 종료 사유 (그 외 null)
  readonly finishReason: FinishReason | null;
  // failed 메시지의 실패 코드 (그 외 null)
  readonly errorCode: GenerationErrorCode | null;
  readonly createdAt: Date;
  readonly editedAt: Date | null;
}

export interface SessionMessagePageOptions {
  // 이 메시지(활성 경로 위)보다 오래된 메시지를 읽는다. 생략하면 리프부터
  readonly before?: MessageId | undefined;
  // 1 이상
  readonly limit: number;
}

// 활성 경로의 한 페이지 (루트 쪽부터 시간 순). nextBefore = 더 오래된 페이지의 before 값, 루트까지 읽었으면 null
export interface SessionMessagePage {
  readonly items: readonly SessionMessageRecord[];
  readonly nextBefore: MessageId | null;
}

// before가 활성 경로에 없음 (다른 분기/다른 대화/없는 메시지)
export interface MessageNotOnActivePath {
  readonly kind: 'before_not_on_path';
}

// 컨텍스트 빌더용: 대화에 고정된 버전의 프롬프트 필드
export interface ChatContextVersionRecord {
  readonly id: CharacterVersionId;
  readonly versionNo: number;
  readonly lang: CharacterLang;
  readonly systemPrompt: string;
  readonly description: string;
  readonly personality: string;
  readonly scenario: string;
  readonly exampleDialogs: readonly string[];
  readonly postHistoryInstructions: string;
}

export interface ChatContextPersonaRecord {
  readonly id: PersonaId;
  readonly name: string;
  readonly description: string;
}

// 컨텍스트 조립 원천. 한 스냅샷(REPEATABLE READ 읽기 전용 트랜잭션)에서 읽는다
export interface ChatContextSourceRecord {
  readonly sessionId: SessionId;
  readonly modelProfileId: ModelProfileId;
  // 같은 스냅샷의 active_leaf_id (전송 트랜잭션이 잠근 뒤 다시 비교한다)
  readonly activeLeafId: MessageId | null;
  // 캐릭터의 현재 이름 ({{char}})
  readonly character: SessionCharacterRefRecord;
  readonly characterVersion: ChatContextVersionRecord;
  // 페르소나 없음 또는 삭제된 페르소나 → null
  readonly persona: ChatContextPersonaRecord | null;
  // listActivePath와 같은 활성 경로 (루트부터 시간 순, 리프가 없으면 [])
  readonly activePath: readonly SessionMessageRecord[];
}

export interface CreateSessionData {
  readonly characterId: CharacterId;
  // 클라이언트가 본 현재 버전 번호. 잠근 뒤의 현재 버전과 다르면 version_conflict
  readonly characterVersionNo: number;
  readonly personaId: PersonaId | null;
  // 서비스가 레지스트리로 검증한 프로필 ID
  readonly modelProfileId: ModelProfileId;
  readonly greetingIndex: number;
}

// undefined인 필드는 바꾸지 않는다 (zod optional 출력과 맞추려고 undefined를 명시적으로 허용)
export interface UpdateSessionData {
  readonly title?: string | undefined;
  readonly modelProfileId?: ModelProfileId | undefined;
}

export interface SessionListOptions {
  readonly characterId?: CharacterId | undefined;
  readonly limit: number;
}

export interface SessionNotFound {
  readonly kind: 'not_found';
}

// 오류 우선순위: character_not_found → version_conflict → greeting_out_of_range → persona_not_found
export type SessionCreateError =
  | { readonly kind: 'character_not_found' }
  | { readonly kind: 'version_conflict' }
  | { readonly kind: 'greeting_out_of_range' }
  | { readonly kind: 'persona_not_found' };

export interface SessionRepository {
  create(owner: UserId, data: CreateSessionData): Promise<Result<SessionRecord, SessionCreateError>>;
  // last_active_at 내림차순, id 오름차순. 삭제됐거나 없는 캐릭터 ID로 거르면 빈 목록이다
  list(owner: UserId, options: SessionListOptions): Promise<readonly SessionSummaryRecord[]>;
  get(owner: UserId, id: SessionId): Promise<Result<SessionRecord, SessionNotFound>>;
  // 제목/모델만 바꾼다 (last_active_at은 바꾸지 않는다)
  update(owner: UserId, id: SessionId, data: UpdateSessionData): Promise<Result<SessionRecord, SessionNotFound>>;
  // soft delete. 메시지 행은 그대로 둔다
  remove(owner: UserId, id: SessionId): Promise<Result<void, SessionNotFound>>;
  // 활성 경로의 최신 limit개(before가 있으면 그보다 오래된 limit개)를 루트 쪽부터 시간 순으로 반환한다.
  // 리프가 없으면 빈 페이지. 경로를 거슬러 오르는 깊이는 limit + 1로 제한된다
  listActivePath(
    owner: UserId,
    id: SessionId,
    options: SessionMessagePageOptions,
  ): Promise<Result<SessionMessagePage, SessionNotFound | MessageNotOnActivePath>>;
  // 컨텍스트 빌더 입력 원천 (고정 버전 내용, 현재 캐릭터 이름, 페르소나, 활성 경로). 쓰기는 하지 않는다
  getChatContextSource(owner: UserId, id: SessionId): Promise<Result<ChatContextSourceRecord, SessionNotFound>>;
}

type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

// jsonb 읽기 규칙: 저장된 값도 경계에서 다시 검증한다
const AlternateGreetingsSchema = z.array(z.string()).readonly();
const ExampleDialogsSchema = z.array(z.string()).readonly();

// 원시 SQL(db.execute)은 drizzle 컬럼 매핑을 거치지 않아 timestamptz가 문자열로 온다 (드라이버 설정에 따라 Date일 수도 있다)
const TimestampSchema = z.union([
  z.date(),
  z
    .string()
    .transform((value) => new Date(value))
    .refine((value) => !Number.isNaN(value.getTime()), { error: 'invalid timestamp' }),
]);

const ActivePathRowSchema = z.object({
  id: MessageIdSchema,
  parent_id: MessageIdSchema.nullable(),
  role: MessageRoleSchema,
  content: z.string(),
  status: MessageStatusSchema,
  model_profile_id: ModelProfileIdSchema.nullable(),
  // finish_reason은 DB CHECK(0004)가 있어도 읽기 경계에서 한 번 더 검증한다
  finish_reason: FinishReasonSchema.nullable(),
  error_code: GenerationErrorCodeSchema.nullable(),
  created_at: TimestampSchema,
  edited_at: TimestampSchema.nullable(),
});

function toMessageRecords(rawRows: unknown): readonly SessionMessageRecord[] {
  const rows = z.array(ActivePathRowSchema).parse(rawRows);
  return rows.map((row) => ({
    id: row.id,
    parentId: row.parent_id,
    role: row.role,
    content: row.content,
    status: row.status,
    modelProfileId: row.model_profile_id,
    finishReason: row.finish_reason,
    errorCode: row.error_code,
    createdAt: row.created_at,
    editedAt: row.edited_at,
  }));
}

const LocatedRowSchema = z.object({ parent_id: MessageIdSchema.nullable() });

// 보이는 대화 조건 (대화 자체 + owner). 캐릭터 조건은 조인(select) 또는 EXISTS(update)로 붙인다
function visibleSession(owner: UserId, id: SessionId): SQL | undefined {
  return and(eq(chatSessions.id, id), eq(chatSessions.ownerId, owner), isNull(chatSessions.deletedAt));
}

// UPDATE … WHERE용: 대화의 캐릭터가 삭제되지 않았다
function activeCharacterExists(db: Executor): SQL {
  return exists(
    db
      .select({ one: sql`1` })
      .from(characters)
      .where(and(eq(characters.id, chatSessions.characterId), isNull(characters.deletedAt))),
  );
}

const activeCharacterJoin = and(eq(characters.id, chatSessions.characterId), isNull(characters.deletedAt));
const pinnedVersionJoin = eq(characterVersions.id, chatSessions.characterVersionId);
// 페르소나 삭제는 persona_id를 NULL로 바꾸지만, 방어적으로 삭제된 페르소나는 조인하지 않는다
const activePersonaJoin = and(eq(personas.id, chatSessions.personaId), isNull(personas.deletedAt));

const refColumns = {
  character: { id: characters.id, name: characters.name },
  characterVersion: {
    id: characterVersions.id,
    versionNo: characterVersions.versionNo,
    lang: characterVersions.lang,
  },
  persona: { id: personas.id, name: personas.name },
};

const sessionColumns = {
  id: chatSessions.id,
  title: chatSessions.title,
  greetingIndex: chatSessions.greetingIndex,
  modelProfileId: chatSessions.modelProfileId,
  lastActiveAt: chatSessions.lastActiveAt,
  createdAt: chatSessions.createdAt,
  ...refColumns,
};

// 활성 리프 메시지 원문의 앞부분 (상관 서브쿼리). 리프가 다른 세션의 메시지면 무시한다.
// 빈 내용(생성 중이거나 토큰 없이 실패한 응답)은 미리보기 없음(null)으로 본다
const lastMessagePreview = sql<string | null>`(select nullif(left(${messages.content}, ${SESSION_MESSAGE_PREVIEW_LENGTH}), '') from ${messages} where ${messages.id} = ${chatSessions.activeLeafId} and ${messages.sessionId} = ${chatSessions.id})`;

const summaryColumns = {
  id: chatSessions.id,
  title: chatSessions.title,
  modelProfileId: chatSessions.modelProfileId,
  lastActiveAt: chatSessions.lastActiveAt,
  createdAt: chatSessions.createdAt,
  ...refColumns,
  lastMessagePreview,
};

async function findVisibleRecord(tx: Executor, owner: UserId, id: SessionId): Promise<SessionRecord | undefined> {
  const rows = await tx
    .select(sessionColumns)
    .from(chatSessions)
    .innerJoin(characters, activeCharacterJoin)
    .innerJoin(characterVersions, pinnedVersionJoin)
    .leftJoin(personas, activePersonaJoin)
    .where(visibleSession(owner, id));
  return rows[0];
}

async function requireVisibleRecord(tx: Executor, owner: UserId, id: SessionId): Promise<SessionRecord> {
  const record = await findVisibleRecord(tx, owner, id);
  if (record === undefined) {
    throw new Error('session disappeared within the transaction');
  }
  return record;
}

// 리프에서 parent_id를 따라 루트까지 올라간다. 단계마다 같은 세션인지 확인한다. depth가 큰 것(루트)부터 반환한다.
// 손상된 데이터의 순환 방지: 단순 경로는 세션의 메시지 수보다 길 수 없으므로 depth를 (메시지 수 - 1)까지로 제한한다.
// 메시지 수는 MATERIALIZED CTE로 한 번만 센다. CYCLE 절은 행마다 방문 배열을 복사해 O(n²)이라 쓰지 않는다.
// 순환이 있으면 같은 메시지가 여러 depth로 나오므로, 메시지마다 가장 작은 depth(처음 방문)만 남긴다
// (CYCLE 절과 같은 결과: 각 메시지를 한 번씩만 돌려준다).
async function selectActivePath(
  executor: Executor,
  sessionId: SessionId,
  leafId: MessageId,
): Promise<readonly SessionMessageRecord[]> {
  const result = await executor.execute(sql`
    WITH RECURSIVE bound AS MATERIALIZED (
      SELECT count(*) AS message_count FROM messages WHERE session_id = ${sessionId}
    ),
    path AS (
      SELECT m.id, m.parent_id, m.session_id, m.role, m.content, m.status, m.model_profile_id,
             m.finish_reason, m.error_code, m.created_at, m.edited_at, 0 AS depth
      FROM messages m
      WHERE m.id = ${leafId} AND m.session_id = ${sessionId}
      UNION ALL
      SELECT p.id, p.parent_id, p.session_id, p.role, p.content, p.status, p.model_profile_id,
             p.finish_reason, p.error_code, p.created_at, p.edited_at, path.depth + 1
      FROM path
      CROSS JOIN bound
      JOIN messages p ON p.id = path.parent_id AND p.session_id = path.session_id
      WHERE path.depth + 1 < bound.message_count
    ),
    first_visit AS (
      SELECT DISTINCT ON (id) id, parent_id, role, content, status, model_profile_id, finish_reason, error_code,
             created_at, edited_at, depth
      FROM path
      ORDER BY id, depth
    )
    SELECT id, parent_id, role, content, status, model_profile_id, finish_reason, error_code, created_at, edited_at
    FROM first_visit
    ORDER BY depth DESC
  `);
  return toMessageRecords(result.rows);
}

// before가 활성 경로(리프 → 루트) 위에 있는지 확인하고 before의 parent_id를 돌려준다 (없으면 undefined).
// id/parent_id만 읽는 좁은 경로 탐색이며, 비용은 리프에서 before까지의 거리(클라이언트가 이미 읽은 메시지 수)다.
// 손상된 데이터의 순환은 selectActivePath와 같은 count(*) 상한으로 막는다.
async function locateOnActivePath(
  executor: Executor,
  sessionId: SessionId,
  leafId: MessageId,
  before: MessageId,
): Promise<{ readonly parentId: MessageId | null } | undefined> {
  const result = await executor.execute(sql`
    WITH RECURSIVE bound AS MATERIALIZED (
      SELECT count(*) AS message_count FROM messages WHERE session_id = ${sessionId}
    ),
    locate AS (
      SELECT m.id, m.parent_id, 0 AS depth
      FROM messages m
      WHERE m.id = ${leafId} AND m.session_id = ${sessionId}
      UNION ALL
      SELECT p.id, p.parent_id, locate.depth + 1
      FROM locate
      CROSS JOIN bound
      JOIN messages p ON p.id = locate.parent_id AND p.session_id = ${sessionId}
      WHERE locate.id <> ${before} AND locate.depth + 1 < bound.message_count
    )
    SELECT parent_id FROM locate WHERE id = ${before} LIMIT 1
  `);
  const [row] = z.array(LocatedRowSchema).parse(result.rows);
  return row === undefined ? undefined : { parentId: row.parent_id };
}

// start에서 루트 쪽으로 최대 limit + 1개를 읽는다 (count(*) 없음: 깊이 상한이 순환도 막는다).
// 순환이 있으면 처음 방문만 남긴다. 결과는 start부터(최신 먼저)다.
async function selectPathPage(
  executor: Executor,
  sessionId: SessionId,
  startId: MessageId,
  limit: number,
): Promise<readonly SessionMessageRecord[]> {
  const result = await executor.execute(sql`
    WITH RECURSIVE page AS (
      SELECT m.id, m.parent_id, m.session_id, m.role, m.content, m.status, m.model_profile_id,
             m.finish_reason, m.error_code, m.created_at, m.edited_at, 0 AS depth
      FROM messages m
      WHERE m.id = ${startId} AND m.session_id = ${sessionId}
      UNION ALL
      SELECT p.id, p.parent_id, p.session_id, p.role, p.content, p.status, p.model_profile_id,
             p.finish_reason, p.error_code, p.created_at, p.edited_at, page.depth + 1
      FROM page
      JOIN messages p ON p.id = page.parent_id AND p.session_id = page.session_id
      WHERE page.depth < ${limit}
    ),
    first_visit AS (
      SELECT DISTINCT ON (id) id, parent_id, role, content, status, model_profile_id, finish_reason, error_code,
             created_at, edited_at, depth
      FROM page
      ORDER BY id, depth
    )
    SELECT id, parent_id, role, content, status, model_profile_id, finish_reason, error_code, created_at, edited_at
    FROM first_visit
    ORDER BY depth ASC
  `);
  return toMessageRecords(result.rows);
}

// 최신 먼저인 limit + 1개 이하의 행을 페이지로 바꾼다 (넘친 1개는 다음 페이지가 있다는 표시)
function toPage(newestFirst: readonly SessionMessageRecord[], limit: number): SessionMessagePage {
  const hasMore = newestFirst.length > limit;
  const items = newestFirst.slice(0, limit).reverse();
  return { items, nextBefore: hasMore ? (items[0]?.id ?? null) : null };
}

// greetingIndex 0 = 첫 인사, i ≥ 1 = alternateGreetings[i - 1]. 범위를 넘으면 undefined
function pickGreeting(greeting: string, alternates: readonly string[], index: number): string | undefined {
  return index === 0 ? greeting : alternates[index - 1];
}

export function createSessionRepository(db: Database): SessionRepository {
  return {
    async create(owner, data) {
      return db.transaction(async (tx): Promise<Result<SessionRecord, SessionCreateError>> => {
        // (1) characters 행만 FOR SHARE로 잠근다 (조인 없음). 발행(FOR NO KEY UPDATE)과 soft delete UPDATE와는
        // 충돌하지만, 다른 생성의 FK 검사(FOR KEY SHARE)와는 충돌하지 않는다. 기다린 뒤에는 커밋된 최신 행으로
        // 다시 평가되므로 삭제됐으면 0행(404)이다. 버전을 조인한 채 잠그면 발행 뒤 재평가에서 행이 사라져
        // 409 대신 404가 되므로, 버전은 (2)의 별도 문장으로 읽는다.
        const [locked] = await tx
          .select({ id: characters.id, currentVersionId: characters.currentVersionId })
          .from(characters)
          .where(and(eq(characters.id, data.characterId), eq(characters.ownerId, owner), isNull(characters.deletedAt)))
          .for('share');
        if (locked === undefined) {
          return err({ kind: 'character_not_found' });
        }
        if (locked.currentVersionId === null) {
          throw new Error('active character has no current version');
        }
        // (2) 새 문장 = 새 스냅샷: 잠금을 기다리는 동안 커밋된 새 버전도 보인다
        const [version] = await tx
          .select({
            versionNo: characterVersions.versionNo,
            greeting: characterVersions.greeting,
            alternateGreetings: characterVersions.alternateGreetings,
          })
          .from(characterVersions)
          .where(eq(characterVersions.id, locked.currentVersionId));
        if (version === undefined) {
          throw new Error('current character version row is missing');
        }
        // (3) 클라이언트가 본 버전이 현재 버전이 아니면 아무것도 쓰지 않는다
        if (version.versionNo !== data.characterVersionNo) {
          return err({ kind: 'version_conflict' });
        }
        // (4) 고정할 버전 기준으로 첫 인사 선택
        const alternates = AlternateGreetingsSchema.parse(version.alternateGreetings);
        const greetingText = pickGreeting(version.greeting, alternates, data.greetingIndex);
        if (greetingText === undefined) {
          return err({ kind: 'greeting_out_of_range' });
        }
        // (5) 페르소나도 단일 테이블 FOR SHARE로 잠근다. FOR KEY SHARE는 soft delete UPDATE(키 열 변경 없음)와
        // 충돌하지 않아 삭제 중인 페르소나에 대화가 붙을 수 있으므로 쓰지 않는다.
        // 잠금 순서는 항상 캐릭터 → 페르소나다 (반대 순서로 잠그는 경로는 없다).
        if (data.personaId !== null) {
          const [persona] = await tx
            .select({ id: personas.id })
            .from(personas)
            .where(and(eq(personas.id, data.personaId), eq(personas.ownerId, owner), isNull(personas.deletedAt)))
            .for('share');
          if (persona === undefined) {
            return err({ kind: 'persona_not_found' });
          }
        }
        // (6) 세션 생성 (last_active_at, created_at은 기본값)
        const [inserted] = await tx
          .insert(chatSessions)
          .values({
            ownerId: owner,
            characterId: locked.id,
            characterVersionId: locked.currentVersionId,
            personaId: data.personaId,
            modelProfileId: data.modelProfileId,
            greetingIndex: data.greetingIndex,
            title: '',
          })
          .returning({ id: chatSessions.id });
        if (inserted === undefined) {
          throw new Error('chat session insert returned no row');
        }
        // (7) 첫 인사를 원문 그대로 루트 메시지로 저장한다. 공백뿐인 첫 인사는 빈 첫 인사로 본다 (빈 말풍선 방지).
        // 순환 FK가 모두 즉시 검사라 메시지를 먼저 넣은 뒤 active_leaf_id를 갱신한다.
        if (greetingText.trim() !== '') {
          const messageId = newMessageId();
          await tx.insert(messages).values({
            id: messageId,
            sessionId: inserted.id,
            parentId: null,
            role: 'assistant',
            content: greetingText,
            status: 'complete',
            modelProfileId: null,
          });
          await tx.update(chatSessions).set({ activeLeafId: messageId }).where(eq(chatSessions.id, inserted.id));
        }
        // (8) FOR SHARE 잠금으로 캐릭터가 아직 삭제되지 않았음이 보장된다
        return ok(await requireVisibleRecord(tx, owner, inserted.id));
      });
    },

    async list(owner, options) {
      return db
        .select(summaryColumns)
        .from(chatSessions)
        .innerJoin(characters, activeCharacterJoin)
        .innerJoin(characterVersions, pinnedVersionJoin)
        .leftJoin(personas, activePersonaJoin)
        .where(
          and(
            eq(chatSessions.ownerId, owner),
            isNull(chatSessions.deletedAt),
            options.characterId === undefined ? undefined : eq(chatSessions.characterId, options.characterId),
          ),
        )
        // 인덱스 chat_sessions_owner_last_active_idx가 (last_active_at DESC NULLS LAST)라 정렬도 NULLS LAST로 맞춘다.
        // drizzle desc()는 DESC(= NULLS FIRST)를 내보내 인덱스 순서를 쓰지 못한다. 열이 NOT NULL이라 결과는 같다.
        .orderBy(sql`${chatSessions.lastActiveAt} desc nulls last`, asc(chatSessions.id))
        .limit(options.limit);
    },

    async get(owner, id) {
      const record = await findVisibleRecord(db, owner, id);
      return record === undefined ? err({ kind: 'not_found' }) : ok(record);
    },

    async update(owner, id, data) {
      return db.transaction(async (tx): Promise<Result<SessionRecord, SessionNotFound>> => {
        const changes = {
          ...(data.title === undefined ? {} : { title: data.title }),
          ...(data.modelProfileId === undefined ? {} : { modelProfileId: data.modelProfileId }),
        };
        if (Object.keys(changes).length === 0) {
          // 바꿀 값이 없으면 (스키마 refine이 막지만) 보이는 대화인지만 확인한다
          const record = await findVisibleRecord(tx, owner, id);
          return record === undefined ? err({ kind: 'not_found' }) : ok(record);
        }
        const updated = await tx
          .update(chatSessions)
          .set(changes)
          .where(and(visibleSession(owner, id), activeCharacterExists(tx)))
          .returning({ id: chatSessions.id });
        if (updated.length === 0) {
          return err({ kind: 'not_found' });
        }
        // UPDATE의 EXISTS는 캐릭터 행을 잠그지 않는다. READ COMMITTED에서 다음 문장은 새 스냅샷이므로,
        // 두 문장 사이에 캐릭터 soft delete가 커밋되면 대화가 더 이상 보이지 않는다. 이때는 500 대신 404로 처리한다.
        const record = await findVisibleRecord(tx, owner, id);
        return record === undefined ? err({ kind: 'not_found' }) : ok(record);
      });
    },

    async remove(owner, id) {
      const deleted = await db
        .update(chatSessions)
        .set({ deletedAt: sql`now()` })
        .where(and(visibleSession(owner, id), activeCharacterExists(db)))
        .returning({ id: chatSessions.id });
      return deleted.length === 0 ? err({ kind: 'not_found' }) : ok(undefined);
    },

    async listActivePath(owner, id, options) {
      // 세 문장을 한 스냅샷에서 읽는다 (문장 사이에 커밋된 전송이 섞이지 않는다). 읽기 전용이라 잠금을 잡지 않는다
      return db.transaction(
        async (tx): Promise<Result<SessionMessagePage, SessionNotFound | MessageNotOnActivePath>> => {
          // (a) 보이는 대화의 활성 리프
          const [session] = await tx
            .select({ activeLeafId: chatSessions.activeLeafId })
            .from(chatSessions)
            .innerJoin(characters, activeCharacterJoin)
            .where(visibleSession(owner, id));
          if (session === undefined) {
            return err({ kind: 'not_found' });
          }
          if (session.activeLeafId === null) {
            return options.before === undefined ? ok({ items: [], nextBefore: null }) : err({ kind: 'before_not_on_path' });
          }
          // (b) before가 있으면 활성 경로 위인지 확인하고 그 부모부터 읽는다
          let startId: MessageId = session.activeLeafId;
          if (options.before !== undefined) {
            const located = await locateOnActivePath(tx, id, session.activeLeafId, options.before);
            if (located === undefined) {
              return err({ kind: 'before_not_on_path' });
            }
            if (located.parentId === null) {
              // before가 루트: 더 오래된 메시지가 없다
              return ok({ items: [], nextBefore: null });
            }
            startId = located.parentId;
          }
          // (c) 최대 limit + 1개
          return ok(toPage(await selectPathPage(tx, id, startId, options.limit), options.limit));
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },

    async getChatContextSource(owner, id) {
      // 세션/캐릭터/버전/페르소나와 활성 경로를 한 스냅샷에서 읽는다 (문장 사이에 커밋된 변경이 섞이지 않는다).
      // 읽기 전용이라 잠금을 잡지 않는다.
      return db.transaction(
        async (tx): Promise<Result<ChatContextSourceRecord, SessionNotFound>> => {
          // (a) 보이는 대화 + 현재 캐릭터 이름 + 고정 버전 내용 + 삭제되지 않은 페르소나
          const [row] = await tx
            .select({
              sessionId: chatSessions.id,
              modelProfileId: chatSessions.modelProfileId,
              activeLeafId: chatSessions.activeLeafId,
              character: { id: characters.id, name: characters.name },
              characterVersion: {
                id: characterVersions.id,
                versionNo: characterVersions.versionNo,
                lang: characterVersions.lang,
                systemPrompt: characterVersions.systemPrompt,
                description: characterVersions.description,
                personality: characterVersions.personality,
                scenario: characterVersions.scenario,
                exampleDialogs: characterVersions.exampleDialogs,
                postHistoryInstructions: characterVersions.postHistoryInstructions,
              },
              persona: { id: personas.id, name: personas.name, description: personas.description },
            })
            .from(chatSessions)
            .innerJoin(characters, activeCharacterJoin)
            .innerJoin(characterVersions, pinnedVersionJoin)
            .leftJoin(personas, activePersonaJoin)
            .where(visibleSession(owner, id));
          if (row === undefined) {
            return err({ kind: 'not_found' });
          }
          // (b) 같은 스냅샷에서 활성 경로
          const activePath = row.activeLeafId === null ? [] : await selectActivePath(tx, id, row.activeLeafId);
          const version = row.characterVersion;
          return ok({
            sessionId: row.sessionId,
            modelProfileId: row.modelProfileId,
            activeLeafId: row.activeLeafId,
            character: row.character,
            characterVersion: {
              id: version.id,
              versionNo: version.versionNo,
              // DB CHECK가 없는 text 열이라 (ADR-027) 템플릿 조회 전에 경계에서 다시 검증한다
              lang: CharacterLangSchema.parse(version.lang),
              systemPrompt: version.systemPrompt,
              description: version.description,
              personality: version.personality,
              scenario: version.scenario,
              // jsonb 읽기 규칙: 저장된 값도 다시 검증한다
              exampleDialogs: ExampleDialogsSchema.parse(version.exampleDialogs),
              postHistoryInstructions: version.postHistoryInstructions,
            },
            persona: row.persona,
            activePath,
          });
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    },
  };
}
