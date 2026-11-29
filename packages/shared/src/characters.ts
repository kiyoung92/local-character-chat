import { z } from 'zod';

import { CharacterLangSchema, TokenEstimateMethodSchema } from './enums.js';
import { CharacterIdSchema, CharacterVersionIdSchema } from './ids.js';
import { DISALLOWED_CHARACTER_MESSAGE, isStorableText } from './internal/text-rules.js';

// 캐릭터 API 계약.
// - GET/POST /api/characters, GET/PATCH/DELETE /api/characters/:id
// - POST /api/characters/:id/versions (새 불변 버전 발행, baseVersionNo가 현재 버전과 다르면 409)
// - POST /api/characters/token-estimate (캐릭터 정의 토큰 수 추정)
// 프롬프트 내용은 버전에만 있고, PATCH는 이름만 바꾼다. 알 수 없는 키는 거부한다 (strictObject → 400, path '').
// creator_notes, source_card, tags, visibility, avatar는 M1 계약에 없다 (보내면 400).

export const CHARACTER_NAME_MAX_LENGTH = 80;
export const CHARACTER_DESCRIPTION_MAX_LENGTH = 20_000;
// 성격, 시나리오, 첫 인사, 시스템 프롬프트
export const CHARACTER_TEXT_MAX_LENGTH = 10_000;
export const CHARACTER_POST_HISTORY_MAX_LENGTH = 5_000;
export const CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT = 20;
export const CHARACTER_EXAMPLE_DIALOGS_MAX_COUNT = 30;
export const CHARACTER_LIST_ENTRY_MAX_LENGTH = 10_000;
// 캐릭터 정의(프롬프트 블록 ①) 권장 토큰 한도. 넘어도 저장은 막지 않는다.
export const CHARACTER_DEFINITION_TOKEN_BUDGET = 3_000;
// 목록 응답의 설명 미리보기 길이 (서버가 자른다)
export const CHARACTER_DESCRIPTION_PREVIEW_LENGTH = 200;

// --- 필드 스키마 ---

// 앞뒤 공백을 제거한 뒤 길이를 검사한다 (공백만 있는 이름은 거부)
export const CharacterNameSchema = z
  .string({ error: '이름을 입력하세요.' })
  .trim()
  .min(1, { error: '이름을 입력하세요.' })
  .max(CHARACTER_NAME_MAX_LENGTH, { error: `이름은 ${String(CHARACTER_NAME_MAX_LENGTH)}자 이하로 입력하세요.` })
  .refine(isStorableText, { error: DISALLOWED_CHARACTER_MESSAGE });

// 프롬프트 텍스트 필드는 trim하지 않는다 (작성자가 넣은 줄바꿈/공백을 그대로 보존). 빈 문자열은 허용한다.
// labelTopic은 조사까지 붙인 라벨이다 (예: '설명은', '시나리오는').
function promptText(labelTopic: string, maxLength: number) {
  return z
    .string({ error: `${labelTopic} 문자열이어야 합니다.` })
    .max(maxLength, { error: `${labelTopic} ${String(maxLength)}자 이하로 입력하세요.` })
    .refine(isStorableText, { error: DISALLOWED_CHARACTER_MESSAGE });
}

export const CharacterDescriptionSchema = promptText('설명은', CHARACTER_DESCRIPTION_MAX_LENGTH);
export const CharacterPersonalitySchema = promptText('성격은', CHARACTER_TEXT_MAX_LENGTH);
export const CharacterScenarioSchema = promptText('시나리오는', CHARACTER_TEXT_MAX_LENGTH);
export const CharacterGreetingSchema = promptText('첫 인사는', CHARACTER_TEXT_MAX_LENGTH);
export const CharacterSystemPromptSchema = promptText('시스템 프롬프트는', CHARACTER_TEXT_MAX_LENGTH);
export const CharacterPostHistoryInstructionsSchema = promptText(
  '대화 기록 뒤 지시는',
  CHARACTER_POST_HISTORY_MAX_LENGTH,
);

// 목록 항목: 공백만 있는 항목은 거부한다 (빈 항목은 UI에서 삭제하게 한다). 오류 path는 예: alternateGreetings.2
const CharacterListEntrySchema = z
  .string({ error: '각 항목은 문자열이어야 합니다.' })
  .max(CHARACTER_LIST_ENTRY_MAX_LENGTH, {
    error: `각 항목은 ${String(CHARACTER_LIST_ENTRY_MAX_LENGTH)}자 이하로 입력하세요.`,
  })
  .refine(isStorableText, { error: DISALLOWED_CHARACTER_MESSAGE })
  .refine((s) => s.trim().length > 0, { error: '내용을 입력하거나 이 항목을 삭제하세요.' });

function promptList(labelTopic: string, maxCount: number) {
  return z
    .array(CharacterListEntrySchema, { error: `${labelTopic} 문자열 목록이어야 합니다.` })
    .max(maxCount, { error: `${labelTopic} 최대 ${String(maxCount)}개까지 추가할 수 있습니다.` });
}

export const CharacterAlternateGreetingsSchema = promptList('대체 인사는', CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT);
// 예시 대화 항목은 자유 형식 텍스트 블록이다 ({{user}}: / {{char}}: 줄을 쓰는 것을 권장)
export const CharacterExampleDialogsSchema = promptList('예시 대화는', CHARACTER_EXAMPLE_DIALOGS_MAX_COUNT);

// --- 요청 ---

// 버전 내용 (모든 필드 필수). 버전 발행 요청과 저장소 입력이 이 형태를 쓴다.
const characterContentShape = {
  description: CharacterDescriptionSchema,
  personality: CharacterPersonalitySchema,
  scenario: CharacterScenarioSchema,
  greeting: CharacterGreetingSchema,
  alternateGreetings: CharacterAlternateGreetingsSchema,
  exampleDialogs: CharacterExampleDialogsSchema,
  systemPrompt: CharacterSystemPromptSchema,
  postHistoryInstructions: CharacterPostHistoryInstructionsSchema,
  lang: CharacterLangSchema,
};

export const CharacterContentSchema = z.strictObject(characterContentShape);
export type CharacterContent = z.output<typeof CharacterContentSchema>;

// 생성: 이름만 필수이고 나머지는 기본값(빈 값, lang 'ko')을 쓴다. 버전 1이 함께 만들어진다.
export const CreateCharacterRequestSchema = z.strictObject({
  name: CharacterNameSchema,
  description: CharacterDescriptionSchema.default(''),
  personality: CharacterPersonalitySchema.default(''),
  scenario: CharacterScenarioSchema.default(''),
  greeting: CharacterGreetingSchema.default(''),
  alternateGreetings: CharacterAlternateGreetingsSchema.default([]),
  exampleDialogs: CharacterExampleDialogsSchema.default([]),
  systemPrompt: CharacterSystemPromptSchema.default(''),
  postHistoryInstructions: CharacterPostHistoryInstructionsSchema.default(''),
  lang: CharacterLangSchema.default('ko'),
});
// 클라이언트가 보내는 형태 (기본값이 있는 필드는 생략 가능)
export type CreateCharacterRequest = z.input<typeof CreateCharacterRequestSchema>;
// 서버가 파싱한 결과 (기본값 적용, 이름 trim)
export type CreateCharacterInput = z.output<typeof CreateCharacterRequestSchema>;

// 이름 변경 전용 (버전을 만들지 않는다). 프롬프트 필드를 보내면 알 수 없는 키로 400.
export const UpdateCharacterRequestSchema = z
  .strictObject({
    name: CharacterNameSchema.optional(),
  })
  .refine((v) => v.name !== undefined, { error: '변경할 항목이 없습니다.' });
export type UpdateCharacterRequest = z.input<typeof UpdateCharacterRequestSchema>;
export type UpdateCharacterInput = z.output<typeof UpdateCharacterRequestSchema>;

// 새 버전 발행: 편집을 시작한 시점의 버전 번호(baseVersionNo)와 전체 내용을 보낸다 (부분 갱신 없음).
// baseVersionNo가 현재 버전과 다르면 409 CONFLICT이고 아무것도 저장하지 않는다.
export const PublishCharacterVersionRequestSchema = z.strictObject({
  baseVersionNo: z
    .number({ error: '기준 버전 번호가 필요합니다.' })
    .int({ error: '기준 버전 번호가 필요합니다.' })
    .positive({ error: '기준 버전 번호가 필요합니다.' }),
  ...characterContentShape,
});
export type PublishCharacterVersionRequest = z.input<typeof PublishCharacterVersionRequestSchema>;
export type PublishCharacterVersionInput = z.output<typeof PublishCharacterVersionRequestSchema>;

// 토큰 추정: 캐릭터 정의 블록(①)에 들어가는 필드만 받는다.
// 첫 인사/대체 인사/대화 기록 뒤 지시는 블록 ①에 들어가지 않으므로 보내면 알 수 없는 키로 400.
export const CharacterTokenEstimateRequestSchema = z.strictObject({
  systemPrompt: CharacterSystemPromptSchema.default(''),
  description: CharacterDescriptionSchema.default(''),
  personality: CharacterPersonalitySchema.default(''),
  scenario: CharacterScenarioSchema.default(''),
  exampleDialogs: CharacterExampleDialogsSchema.default([]),
});
export type CharacterTokenEstimateRequest = z.input<typeof CharacterTokenEstimateRequestSchema>;
export type CharacterTokenEstimateInput = z.output<typeof CharacterTokenEstimateRequestSchema>;

// --- 응답 ---

// 버전 응답. prompt_hash, creator_notes, source_card, visibility는 내보내지 않는다.
export const CharacterVersionSchema = z.object({
  id: CharacterVersionIdSchema,
  versionNo: z.number().int().positive(),
  lang: CharacterLangSchema,
  description: z.string(),
  personality: z.string(),
  scenario: z.string(),
  greeting: z.string(),
  alternateGreetings: z.array(z.string()).readonly(),
  exampleDialogs: z.array(z.string()).readonly(),
  systemPrompt: z.string(),
  postHistoryInstructions: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type CharacterVersion = z.infer<typeof CharacterVersionSchema>;

export const CharacterSchema = z.object({
  id: CharacterIdSchema,
  name: z.string(),
  // 이 캐릭터의 삭제되지 않은 대화 수
  sessionCount: z.number().int().nonnegative(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  currentVersion: CharacterVersionSchema,
});
export type Character = z.infer<typeof CharacterSchema>;

// 목록 항목 (홈 그리드). descriptionPreview는 설명의 앞 CHARACTER_DESCRIPTION_PREVIEW_LENGTH자다.
export const CharacterSummarySchema = z.object({
  id: CharacterIdSchema,
  name: z.string(),
  descriptionPreview: z.string(),
  lang: CharacterLangSchema,
  versionNo: z.number().int().positive(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type CharacterSummary = z.infer<typeof CharacterSummarySchema>;

// 삭제되지 않은 캐릭터를 updated_at 내림차순(같으면 id 오름차순)으로 담는다
export const CharacterListResponseSchema = z.object({
  items: z.array(CharacterSummarySchema).readonly(),
});
export type CharacterListResponse = z.infer<typeof CharacterListResponseSchema>;

// tokenizer는 실제 토크나이저 ID(예: Qwen/Qwen3-8B)이며, heuristic 추정이면 null이다
export const CharacterTokenEstimateSchema = z.object({
  tokens: z.number().int().nonnegative(),
  method: TokenEstimateMethodSchema,
  tokenizer: z.string().nullable(),
  budget: z.number().int().positive(),
});
export type CharacterTokenEstimate = z.infer<typeof CharacterTokenEstimateSchema>;
