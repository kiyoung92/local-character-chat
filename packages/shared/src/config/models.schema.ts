import { z } from 'zod';

import { ModelProfileIdSchema } from '../ids.js';

// config/models.yaml 스키마. 파일 로딩(fs + yaml)은 @lcc/adapters가 담당하고 여기서는 구조만 검증한다.
// 오타를 조기에 잡기 위해 모든 객체는 strict(알 수 없는 키 거부)로 둔다.

export const CHAT_PROFILE_PURPOSES = ['chat', 'summarize'] as const;
export const ChatProfilePurposeSchema = z.enum(CHAT_PROFILE_PURPOSES);
export type ChatProfilePurpose = z.infer<typeof ChatProfilePurposeSchema>;

export const MODEL_PROFILE_KINDS = ['chat', 'embed', 'image'] as const;
export type ModelProfileKind = (typeof MODEL_PROFILE_KINDS)[number];

// Ollama 생성 옵션. think는 사고 모드를 지원하는 모델에만 지정한다.
export const ChatProfileOptionsSchema = z.strictObject({
  think: z.boolean().optional(),
  temperature: z.number().min(0).max(2),
  top_p: z.number().gt(0).max(1),
  top_k: z.int().positive(),
  repeat_penalty: z.number().positive(),
});
export type ChatProfileOptions = z.infer<typeof ChatProfileOptionsSchema>;

export const ChatModelProfileSchema = z.strictObject({
  id: ModelProfileIdSchema,
  kind: z.literal('chat'),
  provider: z.literal('ollama'),
  model: z.string().min(1),
  purposes: z.array(ChatProfilePurposeSchema).min(1),
  // 프로필 단위 고정값 (요청마다 바꾸면 Ollama가 모델을 재로드한다)
  num_ctx: z.int().min(512).max(1_048_576),
  options: ChatProfileOptionsSchema,
  // Hugging Face Hub 토크나이저 저장소 ID (예: Qwen/Qwen3-8B). @lcc/adapters가 @huggingface/tokenizers로 읽으며,
  // 파일은 `make tokenizers`가 고정 리비전으로 미리 내려받는다 (런타임에는 네트워크를 쓰지 않는다).
  tokenizer: z.string().min(1),
  license: z.string().min(1),
  commercial_use: z.boolean(),
});
export type ChatModelProfile = z.infer<typeof ChatModelProfileSchema>;

export const EmbedModelProfileSchema = z.strictObject({
  id: ModelProfileIdSchema,
  kind: z.literal('embed'),
  provider: z.literal('ollama'),
  model: z.string().min(1),
  dim: z.int().positive(),
});
export type EmbedModelProfile = z.infer<typeof EmbedModelProfileSchema>;

// 셸을 거치지 않고 인자 배열로 spawn하므로 NUL 문자만 금지한다
const CliArgSchema = z.string().refine((arg) => !arg.includes('\u0000'), { error: 'must not contain NUL' });

export const ImageModelProfileSchema = z.strictObject({
  id: ModelProfileIdSchema,
  kind: z.literal('image'),
  provider: z.literal('mflux'),
  // 워크스페이스 루트 기준 상대 경로 또는 절대 경로
  executable: CliArgSchema.min(1),
  args: z.array(CliArgSchema),
  timeout_ms: z.int().min(1_000).max(3_600_000),
});
export type ImageModelProfile = z.infer<typeof ImageModelProfileSchema>;

export const ModelProfileSchema = z.discriminatedUnion('kind', [
  ChatModelProfileSchema,
  EmbedModelProfileSchema,
  ImageModelProfileSchema,
]);
export type ModelProfile = z.infer<typeof ModelProfileSchema>;

export const ModelDefaultsSchema = z.strictObject({
  chat: ModelProfileIdSchema,
  summarize: ModelProfileIdSchema,
  embed: ModelProfileIdSchema,
  image: ModelProfileIdSchema,
});
export type ModelDefaults = z.infer<typeof ModelDefaultsSchema>;

// defaults의 각 항목이 가리켜야 하는 프로필 종류와 (chat 계열이면) 용도
const DEFAULT_REQUIREMENTS = {
  chat: { kind: 'chat', purpose: 'chat' },
  summarize: { kind: 'chat', purpose: 'summarize' },
  embed: { kind: 'embed', purpose: null },
  image: { kind: 'image', purpose: null },
} as const satisfies Record<
  keyof ModelDefaults,
  { readonly kind: ModelProfileKind; readonly purpose: ChatProfilePurpose | null }
>;

export const ModelsConfigSchema = z
  .strictObject({
    defaults: ModelDefaultsSchema,
    profiles: z.array(ModelProfileSchema).min(1),
  })
  .superRefine((config, ctx) => {
    // 프로필 ID 중복 금지
    const byId = new Map<string, ModelProfile>();
    config.profiles.forEach((profile, index) => {
      if (byId.has(profile.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate profile id "${profile.id}"`,
          path: ['profiles', index, 'id'],
        });
        return;
      }
      byId.set(profile.id, profile);
    });

    // 각 기본값은 존재하는, 종류(와 용도)가 맞는 프로필을 가리켜야 한다
    for (const slot of ModelDefaultsSchema.keyof().options) {
      const profileId = config.defaults[slot];
      const requirement = DEFAULT_REQUIREMENTS[slot];
      const profile = byId.get(profileId);
      if (profile === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `default ${slot} references unknown profile "${profileId}"`,
          path: ['defaults', slot],
        });
        continue;
      }
      if (profile.kind !== requirement.kind) {
        ctx.addIssue({
          code: 'custom',
          message: `default ${slot} must reference a profile of kind ${requirement.kind}, but "${profileId}" is of kind ${profile.kind}`,
          path: ['defaults', slot],
        });
        continue;
      }
      if (profile.kind === 'chat' && requirement.purpose !== null && !profile.purposes.includes(requirement.purpose)) {
        ctx.addIssue({
          code: 'custom',
          message: `default ${slot} profile "${profileId}" does not list purpose "${requirement.purpose}"`,
          path: ['defaults', slot],
        });
      }
    }
  });
export type ModelsConfig = z.infer<typeof ModelsConfigSchema>;
