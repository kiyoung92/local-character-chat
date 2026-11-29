import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  ASSET_KINDS,
  ASSET_SOURCES,
  AssetKindSchema,
  AssetSourceSchema,
  BLOB_VARIANTS,
  BlobVariantSchema,
  CARD_SPECS,
  CHARACTER_LANGS,
  CHARACTER_VISIBILITIES,
  CardSpecSchema,
  CharacterLangSchema,
  CharacterVisibilitySchema,
  GPU_LEASE_MODES,
  GpuLeaseModeSchema,
  IMAGE_GENERATION_STATUSES,
  ImageGenerationStatusSchema,
  LLM_CALL_PURPOSES,
  LOREBOOK_POSITIONS,
  LlmCallPurposeSchema,
  LorebookPositionSchema,
  MESSAGE_ROLES,
  MESSAGE_STATUSES,
  MessageRoleSchema,
  MessageStatusSchema,
  RERANKER_PROVIDERS,
  RERANK_MODES,
  RerankModeSchema,
  RerankerProviderSchema,
  TOKEN_ESTIMATE_METHODS,
  TokenEstimateMethodSchema,
} from '../src/index.js';

interface EnumCase {
  readonly name: string;
  readonly values: readonly string[];
  readonly schema: z.ZodType;
  readonly expected: readonly string[];
}

const CASES: readonly EnumCase[] = [
  { name: 'MessageRole', values: MESSAGE_ROLES, schema: MessageRoleSchema, expected: ['system', 'user', 'assistant'] },
  {
    name: 'MessageStatus',
    values: MESSAGE_STATUSES,
    schema: MessageStatusSchema,
    expected: ['streaming', 'complete', 'cancelled', 'failed', 'blocked'],
  },
  { name: 'RerankMode', values: RERANK_MODES, schema: RerankModeSchema, expected: ['inherit', 'on', 'off'] },
  { name: 'RerankerProvider', values: RERANKER_PROVIDERS, schema: RerankerProviderSchema, expected: ['noop', 'onnx', 'http'] },
  { name: 'CharacterVisibility', values: CHARACTER_VISIBILITIES, schema: CharacterVisibilitySchema, expected: ['private', 'public'] },
  { name: 'LorebookPosition', values: LOREBOOK_POSITIONS, schema: LorebookPositionSchema, expected: ['before_char', 'after_char'] },
  {
    name: 'LlmCallPurpose',
    values: LLM_CALL_PURPOSES,
    schema: LlmCallPurposeSchema,
    expected: ['chat', 'summarize', 'extract', 'embed', 'rerank', 'image_prompt'],
  },
  { name: 'GpuLeaseMode', values: GPU_LEASE_MODES, schema: GpuLeaseModeSchema, expected: ['shared', 'exclusive'] },
  { name: 'BlobVariant', values: BLOB_VARIANTS, schema: BlobVariantSchema, expected: ['original', '512', '256'] },
  { name: 'AssetKind', values: ASSET_KINDS, schema: AssetKindSchema, expected: ['avatar', 'background', 'expression'] },
  { name: 'AssetSource', values: ASSET_SOURCES, schema: AssetSourceSchema, expected: ['upload', 'generated', 'card_import'] },
  {
    name: 'ImageGenerationStatus',
    values: IMAGE_GENERATION_STATUSES,
    schema: ImageGenerationStatusSchema,
    expected: ['queued', 'running', 'succeeded', 'failed', 'cancelled'],
  },
  { name: 'CardSpec', values: CARD_SPECS, schema: CardSpecSchema, expected: ['chara_card_v2', 'chara_card_v3'] },
  { name: 'CharacterLang', values: CHARACTER_LANGS, schema: CharacterLangSchema, expected: ['ko', 'en', 'ja'] },
  { name: 'TokenEstimateMethod', values: TOKEN_ESTIMATE_METHODS, schema: TokenEstimateMethodSchema, expected: ['tokenizer', 'heuristic'] },
];

describe('공유 열거형 (DB CHECK, DTO, UI의 단일 원천)', () => {
  for (const { name, values, schema, expected } of CASES) {
    describe(name, () => {
      it('설계 문서의 값과 정확히 일치한다', () => {
        expect(values).toEqual(expected);
      });

      it('값이 중복되지 않고 DB CHECK에 안전한 문자만 쓴다 (sql.raw 리터럴 패턴)', () => {
        expect(new Set(values).size).toBe(values.length);
        for (const value of values) {
          expect(value).toMatch(/^[a-z0-9_]+$/);
        }
      });

      it('스키마가 모든 값을 받아들이고 그 외 값을 거부한다', () => {
        for (const value of values) {
          expect(schema.safeParse(value).success, value).toBe(true);
        }
        expect(schema.safeParse('__invalid__').success).toBe(false);
        expect(schema.safeParse('').success).toBe(false);
        expect(schema.safeParse(1).success).toBe(false);
        expect(schema.safeParse(null).success).toBe(false);
      });
    });
  }
});

describe('CharacterLangSchema 오류 메시지 (DB CHECK 없이 zod로만 검증, ADR-027)', () => {
  it('허용되지 않는 값은 한글 안내 메시지로 거부한다', () => {
    const result = CharacterLangSchema.safeParse('fr');

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ message: '언어는 한국어, English, 日本語 중에서 선택하세요.' }]);
  });
});
