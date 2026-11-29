import { and, asc, count, eq, isNull, ne, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';

import { err, ok } from '@lcc/shared';
import type { PersonaId, Result, UserId } from '@lcc/shared';

import type { Database } from '../client.js';
import { characters, chatSessions, personas, users } from '../schema/index.js';
import { PG_UNIQUE_VIOLATION, pgErrorCode, pgErrorConstraint } from './pg-error.js';

// 페르소나 저장소. 모든 조회/변경은 owner로 스코프하며, 삭제는 soft delete(deleted_at)다.
// 기본 페르소나를 켜는 쓰기는 owner의 users 행을 FOR NO KEY UPDATE로 잠가 직렬화한다
// (동시에 여러 페르소나를 기본으로 설정해도 personas_owner_default_uq 위반이 나지 않게 한다).

const PERSONAS_OWNER_DEFAULT_UQ = 'personas_owner_default_uq';

export interface PersonaRecord {
  readonly id: PersonaId;
  readonly name: string;
  readonly description: string;
  readonly isDefault: boolean;
  // 삭제되지 않은 캐릭터에 속한, 삭제되지 않은 대화 수
  readonly sessionCount: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreatePersonaData {
  readonly name: string;
  readonly description: string;
  readonly isDefault: boolean;
}

// undefined인 필드는 바꾸지 않는다 (zod optional 출력과 맞추려고 undefined를 명시적으로 허용)
export interface UpdatePersonaData {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly isDefault?: boolean | undefined;
}

export interface PersonaNotFound {
  readonly kind: 'not_found';
}

export interface PersonaConflict {
  readonly kind: 'conflict';
}

export type PersonaRepositoryError = PersonaNotFound | PersonaConflict;

export interface PersonaRepository {
  // 삭제되지 않은 페르소나를 created_at, id 오름차순으로 반환한다
  list(owner: UserId): Promise<readonly PersonaRecord[]>;
  create(owner: UserId, data: CreatePersonaData): Promise<Result<PersonaRecord, PersonaConflict>>;
  update(owner: UserId, id: PersonaId, data: UpdatePersonaData): Promise<Result<PersonaRecord, PersonaRepositoryError>>;
  // soft delete + 이 페르소나를 쓰던 대화(삭제된 대화 포함)의 persona_id를 NULL로 (한 트랜잭션)
  remove(owner: UserId, id: PersonaId): Promise<Result<void, PersonaNotFound>>;
}

type Executor = Database | Parameters<Parameters<Database['transaction']>[0]>[0];

// 페르소나별 대화 수 (상관 서브쿼리). 삭제된 대화와 삭제된 캐릭터의 대화는 세지 않는다.
function sessionCountExpression(db: Executor): SQL<number> {
  const counted = db
    .select({ value: count() })
    .from(chatSessions)
    .innerJoin(characters, eq(characters.id, chatSessions.characterId))
    .where(
      and(
        eq(chatSessions.personaId, personas.id),
        eq(chatSessions.ownerId, personas.ownerId),
        isNull(chatSessions.deletedAt),
        isNull(characters.deletedAt),
      ),
    );
  return sql<number>`(${counted})`.mapWith(Number);
}

function personaColumns(db: Executor) {
  return {
    id: personas.id,
    name: personas.name,
    description: personas.description,
    isDefault: personas.isDefault,
    sessionCount: sessionCountExpression(db),
    createdAt: personas.createdAt,
    updatedAt: personas.updatedAt,
  };
}

async function lockOwner(tx: Executor, owner: UserId): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, owner)).for('no key update');
}

async function unsetOtherDefaults(tx: Executor, owner: UserId, exceptId?: PersonaId): Promise<void> {
  await tx
    .update(personas)
    .set({ isDefault: false, updatedAt: sql`now()` })
    .where(
      and(
        eq(personas.ownerId, owner),
        eq(personas.isDefault, true),
        isNull(personas.deletedAt),
        exceptId === undefined ? undefined : ne(personas.id, exceptId),
      ),
    );
}

async function findActiveRecord(tx: Executor, owner: UserId, id: PersonaId): Promise<PersonaRecord | undefined> {
  const rows = await tx
    .select(personaColumns(tx))
    .from(personas)
    .where(and(eq(personas.id, id), eq(personas.ownerId, owner), isNull(personas.deletedAt)));
  return rows[0];
}

// 기본 페르소나 부분 유니크 인덱스 위반 (잠금으로 막지만 방어적으로 409로 바꾼다)
function isDefaultConflict(error: unknown): boolean {
  return pgErrorCode(error) === PG_UNIQUE_VIOLATION && pgErrorConstraint(error) === PERSONAS_OWNER_DEFAULT_UQ;
}

export function createPersonaRepository(db: Database): PersonaRepository {
  return {
    async list(owner) {
      return db
        .select(personaColumns(db))
        .from(personas)
        .where(and(eq(personas.ownerId, owner), isNull(personas.deletedAt)))
        .orderBy(asc(personas.createdAt), asc(personas.id));
    },

    async create(owner, data) {
      try {
        const record = await db.transaction(async (tx) => {
          if (data.isDefault) {
            await lockOwner(tx, owner);
            await unsetOtherDefaults(tx, owner);
          }
          const [inserted] = await tx
            .insert(personas)
            .values({ ownerId: owner, name: data.name, description: data.description, isDefault: data.isDefault })
            .returning({
              id: personas.id,
              name: personas.name,
              description: personas.description,
              isDefault: personas.isDefault,
              createdAt: personas.createdAt,
              updatedAt: personas.updatedAt,
            });
          if (inserted === undefined) {
            throw new Error('persona insert returned no row');
          }
          // 새 페르소나를 쓰는 대화는 아직 없다
          return { ...inserted, sessionCount: 0 };
        });
        return ok(record);
      } catch (error) {
        if (isDefaultConflict(error)) {
          return err({ kind: 'conflict' });
        }
        throw error;
      }
    },

    async update(owner, id, data) {
      try {
        return await db.transaction(async (tx): Promise<Result<PersonaRecord, PersonaRepositoryError>> => {
          const settingDefault = data.isDefault === true;
          if (settingDefault) {
            await lockOwner(tx, owner);
          }
          // 대상 행을 먼저 잠근다. 없거나 삭제됐으면 아무것도 쓰지 않고 not_found
          const [target] = await tx
            .select({ id: personas.id })
            .from(personas)
            .where(and(eq(personas.id, id), eq(personas.ownerId, owner), isNull(personas.deletedAt)))
            .for('update');
          if (target === undefined) {
            return err({ kind: 'not_found' });
          }
          if (settingDefault) {
            await unsetOtherDefaults(tx, owner, id);
          }
          await tx
            .update(personas)
            .set({
              ...(data.name === undefined ? {} : { name: data.name }),
              ...(data.description === undefined ? {} : { description: data.description }),
              ...(data.isDefault === undefined ? {} : { isDefault: data.isDefault }),
              updatedAt: sql`now()`,
            })
            .where(and(eq(personas.id, id), eq(personas.ownerId, owner)));
          const record = await findActiveRecord(tx, owner, id);
          if (record === undefined) {
            throw new Error('updated persona disappeared within the transaction');
          }
          return ok(record);
        });
      } catch (error) {
        if (isDefaultConflict(error)) {
          return err({ kind: 'conflict' });
        }
        throw error;
      }
    },

    async remove(owner, id) {
      return db.transaction(async (tx): Promise<Result<void, PersonaNotFound>> => {
        const deleted = await tx
          .update(personas)
          .set({ deletedAt: sql`now()`, isDefault: false, updatedAt: sql`now()` })
          .where(and(eq(personas.id, id), eq(personas.ownerId, owner), isNull(personas.deletedAt)))
          .returning({ id: personas.id });
        if (deleted.length === 0) {
          return err({ kind: 'not_found' });
        }
        // 삭제된 대화도 포함해 연결을 끊는다 (soft delete라 FK ON DELETE SET NULL이 동작하지 않는다)
        await tx
          .update(chatSessions)
          .set({ personaId: null })
          .where(and(eq(chatSessions.personaId, id), eq(chatSessions.ownerId, owner)));
        return ok(undefined);
      });
    },
  };
}
