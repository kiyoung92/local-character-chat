import { boolean, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';

import { LOREBOOK_POSITIONS } from '@lcc/shared';
import type { CharacterId, LorebookEntryId, LorebookPosition } from '@lcc/shared';

import { createdAt, EMPTY_TEXT_ARRAY, enumCheck, updatedAt, vector1024 } from './_helpers.js';
import { characters } from './characters.js';

// 로어북 항목. 키워드 매칭(keys/secondary_keys) 또는 의미 검색(use_semantic + embedding)으로 주입된다.
export const lorebookEntries = pgTable(
  'lorebook_entries',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<LorebookEntryId>(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' })
      .$type<CharacterId>(),
    keys: text('keys').array().notNull().default(EMPTY_TEXT_ARRAY),
    secondaryKeys: text('secondary_keys').array().notNull().default(EMPTY_TEXT_ARRAY),
    content: text('content').notNull(),
    priority: integer('priority').notNull().default(0),
    insertionOrder: integer('insertion_order').notNull().default(0),
    position: text('position').notNull().default('before_char').$type<LorebookPosition>(),
    constant: boolean('constant').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    useSemantic: boolean('use_semantic').notNull().default(false),
    embedding: vector1024('embedding'),
    embedModel: text('embed_model'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    enumCheck('lorebook_entries_position_check', t.position, LOREBOOK_POSITIONS),
    index('lorebook_entries_character_id_idx').on(t.characterId),
  ],
);
