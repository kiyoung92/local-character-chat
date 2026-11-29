import { z } from 'zod';

// 열거형의 단일 원천. DB CHECK 제약, API DTO, UI가 모두 이 `as const` 배열을 사용한다.
// 값 추가는 DB CHECK 제약 교체(NOT VALID + VALIDATE) 마이그레이션과 함께 해야 한다.

export const MESSAGE_ROLES = ['system', 'user', 'assistant'] as const;
export const MessageRoleSchema = z.enum(MESSAGE_ROLES);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const MESSAGE_STATUSES = ['streaming', 'complete', 'cancelled', 'failed', 'blocked'] as const;
export const MessageStatusSchema = z.enum(MESSAGE_STATUSES);
export type MessageStatus = z.infer<typeof MessageStatusSchema>;

export const RERANK_MODES = ['inherit', 'on', 'off'] as const;
export const RerankModeSchema = z.enum(RERANK_MODES);
export type RerankMode = z.infer<typeof RerankModeSchema>;

export const RERANKER_PROVIDERS = ['noop', 'onnx', 'http'] as const;
export const RerankerProviderSchema = z.enum(RERANKER_PROVIDERS);
export type RerankerProvider = z.infer<typeof RerankerProviderSchema>;

export const CHARACTER_VISIBILITIES = ['private', 'public'] as const;
export const CharacterVisibilitySchema = z.enum(CHARACTER_VISIBILITIES);
export type CharacterVisibility = z.infer<typeof CharacterVisibilitySchema>;

export const LOREBOOK_POSITIONS = ['before_char', 'after_char'] as const;
export const LorebookPositionSchema = z.enum(LOREBOOK_POSITIONS);
export type LorebookPosition = z.infer<typeof LorebookPositionSchema>;

export const LLM_CALL_PURPOSES = ['chat', 'summarize', 'extract', 'embed', 'rerank', 'image_prompt'] as const;
export const LlmCallPurposeSchema = z.enum(LLM_CALL_PURPOSES);
export type LlmCallPurpose = z.infer<typeof LlmCallPurposeSchema>;

export const GPU_LEASE_MODES = ['shared', 'exclusive'] as const;
export const GpuLeaseModeSchema = z.enum(GPU_LEASE_MODES);
export type GpuLeaseMode = z.infer<typeof GpuLeaseModeSchema>;

export const BLOB_VARIANTS = ['original', '512', '256'] as const;
export const BlobVariantSchema = z.enum(BLOB_VARIANTS);
export type BlobVariant = z.infer<typeof BlobVariantSchema>;

export const ASSET_KINDS = ['avatar', 'background', 'expression'] as const;
export const AssetKindSchema = z.enum(ASSET_KINDS);
export type AssetKind = z.infer<typeof AssetKindSchema>;

export const ASSET_SOURCES = ['upload', 'generated', 'card_import'] as const;
export const AssetSourceSchema = z.enum(ASSET_SOURCES);
export type AssetSource = z.infer<typeof AssetSourceSchema>;

export const IMAGE_GENERATION_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const;
export const ImageGenerationStatusSchema = z.enum(IMAGE_GENERATION_STATUSES);
export type ImageGenerationStatus = z.infer<typeof ImageGenerationStatusSchema>;

export const CARD_SPECS = ['chara_card_v2', 'chara_card_v3'] as const;
export const CardSpecSchema = z.enum(CARD_SPECS);
export type CardSpec = z.infer<typeof CardSpecSchema>;
