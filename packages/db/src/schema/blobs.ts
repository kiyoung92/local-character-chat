import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

import { BLOB_VARIANTS } from '@lcc/shared';
import type { BlobSha256, BlobVariant } from '@lcc/shared';

import { createdAt, enumCheck, sha256Check } from './_helpers.js';

// 내용 주소 blob 메타데이터. 실제 바이트는 BLOB_ROOT 아래 파일로 저장한다.
export const blobs = pgTable(
  'blobs',
  {
    id: text('id').primaryKey().$type<BlobSha256>(),
    mime: text('mime').notNull(),
    byteSize: integer('byte_size').notNull(),
    width: integer('width'),
    height: integer('height'),
    createdAt: createdAt(),
  },
  (t) => [sha256Check('blobs_id_sha256_check', t.id), check('blobs_byte_size_check', sql`${t.byteSize} > 0`)],
);

// 원본 blob의 변형(512/256 WebP 등). 변형도 하나의 blob이다.
export const blobVariants = pgTable(
  'blob_variants',
  {
    blobId: text('blob_id')
      .notNull()
      .references(() => blobs.id, { onDelete: 'cascade' })
      .$type<BlobSha256>(),
    variant: text('variant').notNull().$type<BlobVariant>(),
    variantBlobId: text('variant_blob_id')
      .notNull()
      .references(() => blobs.id, { onDelete: 'restrict' })
      .$type<BlobSha256>(),
  },
  (t) => [
    primaryKey({ name: 'blob_variants_pk', columns: [t.blobId, t.variant] }),
    enumCheck('blob_variants_variant_check', t.variant, BLOB_VARIANTS),
    index('blob_variants_variant_blob_id_idx').on(t.variantBlobId),
    // 자기 자신을 변형으로 두면 blob 삭제 시 cascade/restrict 결과가 트리거 순서에 좌우된다.
    // 원본(original) 변형도 별도로 재인코딩한 blob이다 (설계 §16).
    check('blob_variants_distinct_check', sql`${t.blobId} <> ${t.variantBlobId}`),
  ],
);
