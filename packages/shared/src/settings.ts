import { z } from 'zod';

import { RerankerProviderSchema } from './enums.js';

// 전역 설정(app_settings 테이블)의 key -> 값 스키마. 값은 jsonb로 저장되고 읽을 때 이 스키마로 검증한다.

export const RerankerSettingsSchema = z
  .object({
    enabled: z.boolean().default(false),
    provider: RerankerProviderSchema.default('noop'),
    // 1단계 검색에서 리랭커로 넘길 후보 수
    candidates: z.int().min(1).max(100).default(20),
    // 리랭크 후 최종으로 주입할 개수
    topK: z.int().min(1).max(100).default(6),
    // 초과 시 1단계 순서로 폴백
    timeoutMs: z.int().min(50).max(10_000).default(600),
  })
  .refine((settings) => settings.topK <= settings.candidates, {
    error: 'topK must not exceed candidates',
    path: ['topK'],
  });
export type RerankerSettings = z.output<typeof RerankerSettingsSchema>;

// 설정 키 목록. 키를 추가하면 아래 스키마 맵에도 반드시 추가해야 한다 (satisfies로 강제)
export const APP_SETTING_KEYS = ['reranker'] as const;
export const AppSettingKeySchema = z.enum(APP_SETTING_KEYS);
export type AppSettingKey = z.infer<typeof AppSettingKeySchema>;

export const APP_SETTINGS_SCHEMAS = {
  reranker: RerankerSettingsSchema,
} as const satisfies Record<AppSettingKey, z.ZodType>;

export type AppSettings = {
  readonly [K in AppSettingKey]: z.output<(typeof APP_SETTINGS_SCHEMAS)[K]>;
};
