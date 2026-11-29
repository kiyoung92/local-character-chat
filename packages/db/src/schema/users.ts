import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import type { PersonaId, UserId } from '@lcc/shared';

import { createdAt, nullableTimestamp, updatedAt } from './_helpers.js';

// 사용자. M0~M1은 단일 'local' 사용자만 시드한다 (owner_id 스코프는 처음부터 유지).
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom().$type<UserId>(),
  displayName: text('display_name').notNull(),
  createdAt: createdAt(),
});

// 사용자 페르소나. 사용자당 기본 페르소나는 최대 1개.
// 삭제는 soft delete(deleted_at)이며, 삭제된 페르소나는 기본일 수 없다 (CHECK).
export const personas = pgTable(
  'personas',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<PersonaId>(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' })
      .$type<UserId>(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: nullableTimestamp('deleted_at'),
  },
  (t) => [
    uniqueIndex('personas_owner_default_uq').on(t.ownerId).where(sql`${t.isDefault}`),
    // 목록 조회(created_at, id 오름차순)용. 삭제되지 않은 행만 담는다
    index('personas_owner_created_idx')
      .on(t.ownerId, t.createdAt, t.id)
      .where(sql`${t.deletedAt} IS NULL`),
    check('personas_deleted_not_default_check', sql`${t.deletedAt} IS NULL OR NOT ${t.isDefault}`),
  ],
);
