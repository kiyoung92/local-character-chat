import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { ASSET_KINDS, ASSET_SOURCES, CARD_SPECS, CHARACTER_VISIBILITIES } from '@lcc/shared';
import type {
  AssetId,
  AssetKind,
  AssetSource,
  BlobSha256,
  CardSpec,
  CharacterId,
  CharacterLang,
  CharacterVersionId,
  CharacterVisibility,
  ImportId,
  TagId,
  UserId,
} from '@lcc/shared';

import {
  createdAt,
  EMPTY_JSONB_ARRAY,
  enumCheck,
  nullableTimestamp,
  updatedAt,
  vector1024,
} from './_helpers.js';
import { blobs } from './blobs.js';
import { users } from './users.js';

// 캐릭터 본체. 프롬프트 내용은 불변 버전(character_versions)에 있고, current_version_id가 최신 발행본을 가리킨다.
export const characters = pgTable(
  'characters',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<CharacterId>(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' })
      .$type<UserId>(),
    name: text('name').notNull(),
    visibility: text('visibility').notNull().default('private').$type<CharacterVisibility>(),
    // 순환 FK (characters <-> character_versions). 버전은 캐릭터와 함께만 지워지므로(0002 트리거) SET NULL은 그 cascade 중에만 동작한다.
    currentVersionId: uuid('current_version_id')
      .references((): AnyPgColumn => characterVersions.id, { onDelete: 'set null' })
      .$type<CharacterVersionId>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: nullableTimestamp('deleted_at'),
  },
  (t) => [
    enumCheck('characters_visibility_check', t.visibility, CHARACTER_VISIBILITIES),
    index('characters_owner_updated_idx')
      .on(t.ownerId, t.updatedAt.desc())
      .where(sql`${t.deletedAt} IS NULL`),
    // 버전 삭제(캐릭터 cascade) 시 ON DELETE SET NULL이 characters를 전체 스캔하지 않도록 FK 컬럼에 인덱스를 둔다
    index('characters_current_version_id_idx').on(t.currentVersionId),
  ],
);

// 캐릭터 버전. 불변이며 세션은 생성 시점 버전을 고정한다.
// 0002 마이그레이션의 character_versions_guard 트리거가 UPDATE와 (캐릭터 삭제 cascade가 아닌) 단독 DELETE를 거부한다.
export const characterVersions = pgTable(
  'character_versions',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<CharacterVersionId>(),
    characterId: uuid('character_id')
      .notNull()
      .references((): AnyPgColumn => characters.id, { onDelete: 'cascade' })
      .$type<CharacterId>(),
    versionNo: integer('version_no').notNull(),
    description: text('description').notNull().default(''),
    personality: text('personality').notNull().default(''),
    scenario: text('scenario').notNull().default(''),
    greeting: text('greeting').notNull().default(''),
    alternateGreetings: jsonb('alternate_greetings').notNull().default(EMPTY_JSONB_ARRAY).$type<readonly string[]>(),
    exampleDialogs: jsonb('example_dialogs').notNull().default(EMPTY_JSONB_ARRAY).$type<readonly string[]>(),
    systemPrompt: text('system_prompt').notNull().default(''),
    postHistoryInstructions: text('post_history_instructions').notNull().default(''),
    // UI 전용 메모 (프롬프트에 넣지 않는다). 구조는 M5 카드 import에서 zod로 확정한다.
    creatorNotes: jsonb('creator_notes').$type<unknown>(),
    // CHARACTER_LANGS 중 하나. DB CHECK 없이 API 경계의 zod로만 검증한다 (ADR-027, 타입만 좁힌다)
    lang: text('lang').notNull().$type<CharacterLang>(),
    // 프롬프트에 영향을 주는 필드 + lang의 sha256 (repositories/prompt-hash.ts, 'lcc.character-prompt.v1')
    promptHash: text('prompt_hash').notNull(),
    // 원본 카드 전체 (손실 없는 재내보내기용)
    sourceCard: jsonb('source_card').$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('character_versions_character_version_no_uq').on(t.characterId, t.versionNo),
    check('character_versions_version_no_check', sql`${t.versionNo} > 0`),
  ],
);

export const tags = pgTable(
  'tags',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<TagId>(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' })
      .$type<UserId>(),
    name: text('name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique('tags_owner_name_uq').on(t.ownerId, t.name)],
);

export const characterTags = pgTable(
  'character_tags',
  {
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' })
      .$type<CharacterId>(),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' })
      .$type<TagId>(),
  },
  (t) => [
    primaryKey({ name: 'character_tags_pk', columns: [t.characterId, t.tagId] }),
    index('character_tags_tag_id_idx').on(t.tagId),
  ],
);

// 캐릭터 검색용 비정규화 테이블 (trigram + 벡터 하이브리드 검색)
export const characterSearch = pgTable(
  'character_search',
  {
    characterId: uuid('character_id')
      .primaryKey()
      .references(() => characters.id, { onDelete: 'cascade' })
      .$type<CharacterId>(),
    searchText: text('search_text').notNull(),
    embedding: vector1024('embedding'),
    // 임베딩 모델 교체 시 blue/green 재색인 판별용
    embedModel: text('embed_model'),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('character_search_search_text_trgm_idx').using('gin', t.searchText.op('gin_trgm_ops')),
    index('character_search_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
  ],
);

// 캐릭터 이미지 에셋 (아바타/배경/표정). 대표 아바타는 캐릭터당 최대 1개.
export const characterAssets = pgTable(
  'character_assets',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<AssetId>(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' })
      .$type<CharacterId>(),
    kind: text('kind').notNull().$type<AssetKind>(),
    name: text('name').notNull().default(''),
    blobId: text('blob_id')
      .notNull()
      .references(() => blobs.id, { onDelete: 'restrict' })
      .$type<BlobSha256>(),
    isPrimary: boolean('is_primary').notNull().default(false),
    source: text('source').notNull().$type<AssetSource>(),
    createdAt: createdAt(),
  },
  (t) => [
    enumCheck('character_assets_kind_check', t.kind, ASSET_KINDS),
    enumCheck('character_assets_source_check', t.source, ASSET_SOURCES),
    uniqueIndex('character_assets_primary_avatar_uq')
      .on(t.characterId)
      .where(sql`${t.kind} = 'avatar' AND ${t.isPrimary}`),
    index('character_assets_blob_id_idx').on(t.blobId),
    index('character_assets_character_kind_idx').on(t.characterId, t.kind),
  ],
);

// Character Card import 기록. 원본 카드 파일은 재인코딩 없이 blob으로 보관한다.
export const characterImports = pgTable(
  'character_imports',
  {
    id: uuid('id').primaryKey().defaultRandom().$type<ImportId>(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' })
      .$type<CharacterId>(),
    originalBlobId: text('original_blob_id')
      .notNull()
      .references(() => blobs.id, { onDelete: 'restrict' })
      .$type<BlobSha256>(),
    spec: text('spec').notNull().$type<CardSpec>(),
    createdAt: createdAt(),
  },
  (t) => [
    enumCheck('character_imports_spec_check', t.spec, CARD_SPECS),
    index('character_imports_character_id_idx').on(t.characterId),
    index('character_imports_original_blob_id_idx').on(t.originalBlobId),
  ],
);
