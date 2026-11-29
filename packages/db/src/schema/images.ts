import { sql } from 'drizzle-orm';
import { boolean, index, integer, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { IMAGE_GENERATION_STATUSES } from '@lcc/shared';
import type { BlobSha256, CharacterId, ImageGenerationId, ImageGenerationStatus, ModelProfileId } from '@lcc/shared';

import { createdAt, enumCheck } from './_helpers.js';
import { blobs } from './blobs.js';
import { characters } from './characters.js';

// 이미지(아바타) 생성 요청. 후보 이미지는 image_generation_outputs에 저장된다.
export const imageGenerations = pgTable(
  'image_generations',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<ImageGenerationId>(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' })
      .$type<CharacterId>(),
    modelProfileId: text('model_profile_id').notNull().$type<ModelProfileId>(),
    prompt: text('prompt').notNull(),
    negativePrompt: text('negative_prompt'),
    seeds: integer('seeds').array().notNull().$type<readonly number[]>(),
    steps: integer('steps').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    status: text('status').notNull().default('queued').$type<ImageGenerationStatus>(),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [
    enumCheck('image_generations_status_check', t.status, IMAGE_GENERATION_STATUSES),
    index('image_generations_character_created_idx').on(t.characterId, t.createdAt.desc()),
  ],
);

// 생성 결과 후보. 요청당 선택(chosen)은 최대 1개.
export const imageGenerationOutputs = pgTable(
  'image_generation_outputs',
  {
    generationId: uuid('generation_id')
      .notNull()
      .references(() => imageGenerations.id, { onDelete: 'cascade' })
      .$type<ImageGenerationId>(),
    blobId: text('blob_id')
      .notNull()
      .references(() => blobs.id, { onDelete: 'restrict' })
      .$type<BlobSha256>(),
    seed: integer('seed').notNull(),
    chosen: boolean('chosen').notNull().default(false),
  },
  (t) => [
    primaryKey({ name: 'image_generation_outputs_pk', columns: [t.generationId, t.blobId] }),
    uniqueIndex('image_generation_outputs_chosen_uq')
      .on(t.generationId)
      .where(sql`${t.chosen}`),
    index('image_generation_outputs_blob_id_idx').on(t.blobId),
  ],
);
