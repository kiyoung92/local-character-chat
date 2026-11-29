import { sql } from 'drizzle-orm';
import { boolean, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import type { PersonaId, UserId } from '@lcc/shared';

import { createdAt, updatedAt } from './_helpers.js';

// 사용자. M0~M1은 단일 'local' 사용자만 시드한다 (owner_id 스코프는 처음부터 유지).
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom().$type<UserId>(),
  displayName: text('display_name').notNull(),
  createdAt: createdAt(),
});

// 사용자 페르소나. 사용자당 기본 페르소나는 최대 1개.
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
  },
  (t) => [uniqueIndex('personas_owner_default_uq').on(t.ownerId).where(sql`${t.isDefault}`)],
);
