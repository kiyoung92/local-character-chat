import { sql } from 'drizzle-orm';
import { check, jsonb, pgTable, smallint, text, timestamp } from 'drizzle-orm/pg-core';

import { GPU_LEASE_MODES } from '@lcc/shared';
import type { AppSettingKey, GpuLeaseMode } from '@lcc/shared';

import { enumCheck, updatedAt } from './_helpers.js';

// 전역 설정 (key -> jsonb). 값은 읽을 때 @lcc/shared의 APP_SETTINGS_SCHEMAS로 검증한다.
export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey().$type<AppSettingKey>(),
  value: jsonb('value').notNull().$type<unknown>(),
  updatedAt: updatedAt(),
});

// GPU 사용권 (단일 행). exclusive는 이미지 생성 등 Ollama 모델 언로드가 필요한 작업이 잡는다.
export const gpuLease = pgTable(
  'gpu_lease',
  {
    id: smallint('id').primaryKey().default(1),
    mode: text('mode').notNull().$type<GpuLeaseMode>(),
    holder: text('holder').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [
    check('gpu_lease_singleton_check', sql`${t.id} = 1`),
    enumCheck('gpu_lease_mode_check', t.mode, GPU_LEASE_MODES),
  ],
);
