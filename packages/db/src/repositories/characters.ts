import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import { CHARACTER_DESCRIPTION_PREVIEW_LENGTH, err, ok } from '@lcc/shared';
import type {
  CharacterContent,
  CharacterId,
  CharacterLang,
  CharacterVersionId,
  Result,
  UserId,
} from '@lcc/shared';

import type { Database } from '../client.js';
import { characters, characterVersions, chatSessions } from '../schema/index.js';
import { PG_UNIQUE_VIOLATION, pgErrorCode, pgErrorConstraint } from './pg-error.js';
import { computePromptHash } from './prompt-hash.js';

// 캐릭터 저장소. 모든 조회/변경은 owner로 스코프하며, 삭제는 soft delete(deleted_at)다.
// 프롬프트 내용은 불변 버전(character_versions)에만 쓴다 (0002 트리거가 버전 UPDATE/단독 DELETE를 거부한다).
// - 생성: 캐릭터 + 버전 1 + current_version_id 갱신을 한 트랜잭션으로 (하나라도 실패하면 모두 롤백)
// - 발행: characters 행을 FOR NO KEY UPDATE로 잠가 같은 캐릭터의 발행을 직렬화하고, 기준 버전이 현재 버전과 같을 때만 +1 버전을 만든다
// - 삭제된 캐릭터의 대화는 chat_sessions.deleted_at을 바꾸지 않고 조회 시 characters.deleted_at IS NULL 조인으로 숨긴다 (ADR-028)

const CHARACTER_VERSION_NO_UQ = 'character_versions_character_version_no_uq';

export interface CharacterVersionRecord {
  readonly id: CharacterVersionId;
  readonly versionNo: number;
  readonly lang: CharacterLang;
  readonly description: string;
  readonly personality: string;
  readonly scenario: string;
  readonly greeting: string;
  readonly alternateGreetings: readonly string[];
  readonly exampleDialogs: readonly string[];
  readonly systemPrompt: string;
  readonly postHistoryInstructions: string;
  readonly createdAt: Date;
}

export interface CharacterRecord {
  readonly id: CharacterId;
  readonly name: string;
  // 이 캐릭터의 삭제되지 않은 대화 수
  readonly sessionCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly currentVersion: CharacterVersionRecord;
}

export interface CharacterSummaryRecord {
  readonly id: CharacterId;
  readonly name: string;
  // 현재 버전 설명의 앞 CHARACTER_DESCRIPTION_PREVIEW_LENGTH자 (Postgres left(), 문자 단위)
  readonly descriptionPreview: string;
  readonly lang: CharacterLang;
  readonly versionNo: number;
  readonly updatedAt: Date;
}

export interface CreateCharacterData {
  readonly name: string;
  readonly content: CharacterContent;
}

export interface CharacterNotFound {
  readonly kind: 'not_found';
}

// 기준 버전이 현재 버전과 다르다 (다른 곳에서 먼저 발행됨)
export interface CharacterVersionConflict {
  readonly kind: 'version_conflict';
}

export type CharacterPublishError = CharacterNotFound | CharacterVersionConflict;

export interface CharacterRepository {
  // 삭제되지 않은 캐릭터를 updated_at 내림차순, id 오름차순으로 반환한다
  list(owner: UserId): Promise<readonly CharacterSummaryRecord[]>;
  get(owner: UserId, id: CharacterId): Promise<Result<CharacterRecord, CharacterNotFound>>;
  create(owner: UserId, data: CreateCharacterData): Promise<CharacterRecord>;
  // 이름만 바꾼다 (버전을 만들지 않는다, updated_at 갱신)
  rename(owner: UserId, id: CharacterId, name: string): Promise<Result<CharacterRecord, CharacterNotFound>>;
  // baseVersionNo가 현재 버전 번호와 같으면 baseVersionNo + 1 버전을 만들고 current_version_id를 옮긴다
  publishVersion(
    owner: UserId,
    id: CharacterId,
    baseVersionNo: number,
    content: CharacterContent,
  ): Promise<Result<CharacterRecord, CharacterPublishError>>;
  // soft delete. 버전과 대화 행은 그대로 둔다
  remove(owner: UserId, id: CharacterId): Promise<Result<void, CharacterNotFound>>;
}

type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

// 캐릭터별 대화 수 (상관 서브쿼리). 삭제된 대화는 세지 않는다.
function sessionCountExpression(db: Executor): SQL<number> {
  const counted = db
    .select({ value: count() })
    .from(chatSessions)
    .where(
      and(
        eq(chatSessions.characterId, characters.id),
        eq(chatSessions.ownerId, characters.ownerId),
        isNull(chatSessions.deletedAt),
      ),
    );
  return sql<number>`(${counted})`.mapWith(Number);
}

function characterColumns(db: Executor) {
  return {
    id: characters.id,
    name: characters.name,
    sessionCount: sessionCountExpression(db),
    createdAt: characters.createdAt,
    updatedAt: characters.updatedAt,
    currentVersion: {
      id: characterVersions.id,
      versionNo: characterVersions.versionNo,
      lang: characterVersions.lang,
      description: characterVersions.description,
      personality: characterVersions.personality,
      scenario: characterVersions.scenario,
      greeting: characterVersions.greeting,
      alternateGreetings: characterVersions.alternateGreetings,
      exampleDialogs: characterVersions.exampleDialogs,
      systemPrompt: characterVersions.systemPrompt,
      postHistoryInstructions: characterVersions.postHistoryInstructions,
      createdAt: characterVersions.createdAt,
    },
  };
}

function activeCharacter(owner: UserId, id: CharacterId): SQL | undefined {
  return and(eq(characters.id, id), eq(characters.ownerId, owner), isNull(characters.deletedAt));
}

async function findActiveRecord(tx: Executor, owner: UserId, id: CharacterId): Promise<CharacterRecord | undefined> {
  const rows = await tx
    .select(characterColumns(tx))
    .from(characters)
    .innerJoin(characterVersions, eq(characterVersions.id, characters.currentVersionId))
    .where(activeCharacter(owner, id));
  return rows[0];
}

async function requireActiveRecord(tx: Executor, owner: UserId, id: CharacterId): Promise<CharacterRecord> {
  const record = await findActiveRecord(tx, owner, id);
  if (record === undefined) {
    throw new Error('character disappeared within the transaction');
  }
  return record;
}

async function insertVersion(
  tx: Executor,
  characterId: CharacterId,
  versionNo: number,
  content: CharacterContent,
): Promise<CharacterVersionId> {
  const [inserted] = await tx
    .insert(characterVersions)
    .values({
      characterId,
      versionNo,
      description: content.description,
      personality: content.personality,
      scenario: content.scenario,
      greeting: content.greeting,
      alternateGreetings: content.alternateGreetings,
      exampleDialogs: content.exampleDialogs,
      systemPrompt: content.systemPrompt,
      postHistoryInstructions: content.postHistoryInstructions,
      lang: content.lang,
      promptHash: computePromptHash(content),
    })
    .returning({ id: characterVersions.id });
  if (inserted === undefined) {
    throw new Error('character version insert returned no row');
  }
  return inserted.id;
}

// 같은 (character_id, version_no) 버전이 이미 있다 (잠금으로 막지만 방어적으로 409로 바꾼다)
function isVersionNoConflict(error: unknown): boolean {
  return pgErrorCode(error) === PG_UNIQUE_VIOLATION && pgErrorConstraint(error) === CHARACTER_VERSION_NO_UQ;
}

export function createCharacterRepository(db: Database): CharacterRepository {
  return {
    async list(owner) {
      return db
        .select({
          id: characters.id,
          name: characters.name,
          descriptionPreview: sql<string>`left(${characterVersions.description}, ${CHARACTER_DESCRIPTION_PREVIEW_LENGTH})`,
          lang: characterVersions.lang,
          versionNo: characterVersions.versionNo,
          updatedAt: characters.updatedAt,
        })
        .from(characters)
        .innerJoin(characterVersions, eq(characterVersions.id, characters.currentVersionId))
        .where(and(eq(characters.ownerId, owner), isNull(characters.deletedAt)))
        .orderBy(desc(characters.updatedAt), asc(characters.id));
    },

    async get(owner, id) {
      const record = await findActiveRecord(db, owner, id);
      return record === undefined ? err({ kind: 'not_found' }) : ok(record);
    },

    async create(owner, data) {
      return db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(characters)
          .values({ ownerId: owner, name: data.name })
          .returning({ id: characters.id });
        if (inserted === undefined) {
          throw new Error('character insert returned no row');
        }
        const versionId = await insertVersion(tx, inserted.id, 1, data.content);
        await tx.update(characters).set({ currentVersionId: versionId }).where(eq(characters.id, inserted.id));
        return requireActiveRecord(tx, owner, inserted.id);
      });
    },

    async rename(owner, id, name) {
      return db.transaction(async (tx): Promise<Result<CharacterRecord, CharacterNotFound>> => {
        const updated = await tx
          .update(characters)
          .set({ name, updatedAt: sql`now()` })
          .where(activeCharacter(owner, id))
          .returning({ id: characters.id });
        if (updated.length === 0) {
          return err({ kind: 'not_found' });
        }
        return ok(await requireActiveRecord(tx, owner, id));
      });
    },

    async publishVersion(owner, id, baseVersionNo, content) {
      try {
        return await db.transaction(async (tx): Promise<Result<CharacterRecord, CharacterPublishError>> => {
          // (1) characters 행만 FOR NO KEY UPDATE로 잠근다 (조인 없음). 뒤의 UPDATE는 키 열을 바꾸지 않으므로
          // FOR UPDATE까지는 필요 없다. NO KEY UPDATE는 발행끼리는 직렬화하면서도, 자식 행(chat_sessions,
          // character_versions 등) INSERT의 FK 검사가 잡는 FOR KEY SHARE와는 충돌하지 않는다.
          // READ COMMITTED에서 다른 발행을 기다린 뒤에는 커밋된 최신 행(새 current_version_id, deleted_at)으로 다시 평가된다.
          // character_versions를 조인한 채 행을 잠그면 재평가 시 옛 버전 행과 더 이상 조인되지 않아
          // 행이 사라진 것처럼 보이고 409 대신 404가 된다. 그래서 버전 번호는 (2)의 별도 문장으로 읽는다.
          const [locked] = await tx
            .select({ id: characters.id, currentVersionId: characters.currentVersionId })
            .from(characters)
            .where(activeCharacter(owner, id))
            .for('no key update');
          if (locked === undefined) {
            return err({ kind: 'not_found' });
          }
          if (locked.currentVersionId === null) {
            throw new Error('active character has no current version');
          }
          // (2) 새 문장 = 새 스냅샷: 잠금을 기다리는 동안 커밋된 버전도 보인다
          const [current] = await tx
            .select({ versionNo: characterVersions.versionNo })
            .from(characterVersions)
            .where(eq(characterVersions.id, locked.currentVersionId));
          if (current === undefined) {
            throw new Error('current character version row is missing');
          }
          if (current.versionNo !== baseVersionNo) {
            return err({ kind: 'version_conflict' });
          }
          const versionId = await insertVersion(tx, id, baseVersionNo + 1, content);
          await tx
            .update(characters)
            .set({ currentVersionId: versionId, updatedAt: sql`now()` })
            .where(eq(characters.id, id));
          return ok(await requireActiveRecord(tx, owner, id));
        });
      } catch (error) {
        if (isVersionNoConflict(error)) {
          return err({ kind: 'version_conflict' });
        }
        throw error;
      }
    },

    async remove(owner, id) {
      const deleted = await db
        .update(characters)
        .set({ deletedAt: sql`now()`, updatedAt: sql`now()` })
        .where(activeCharacter(owner, id))
        .returning({ id: characters.id });
      return deleted.length === 0 ? err({ kind: 'not_found' }) : ok(undefined);
    },
  };
}
