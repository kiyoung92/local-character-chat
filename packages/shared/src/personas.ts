import { z } from 'zod';

import { PersonaIdSchema } from './ids.js';

// 페르소나 API 계약 (GET/POST /api/personas, PATCH/DELETE /api/personas/:id).
// 이름 중복은 허용하며, 알 수 없는 키는 거부한다 (strictObject → 400, path '').

export const PERSONA_NAME_MAX_LENGTH = 80;
export const PERSONA_DESCRIPTION_MAX_LENGTH = 2000;

// PostgreSQL text 컬럼은 NUL(\u0000)을 저장할 수 없다 (SQLSTATE 22021 → 500).
// 경계에서 미리 거부해 400 VALIDATION_FAILED로 응답하게 한다.
const DISALLOWED_CHARACTER_MESSAGE = '사용할 수 없는 문자가 포함되어 있습니다.';
const hasNoNulCharacter = (s: string): boolean => !s.includes('\u0000');

// 앞뒤 공백을 제거한 뒤 길이를 검사한다 (공백만 있는 이름은 거부)
export const PersonaNameSchema = z
  .string({ error: '이름을 입력하세요.' })
  .trim()
  .min(1, { error: '이름을 입력하세요.' })
  .max(PERSONA_NAME_MAX_LENGTH, { error: `이름은 ${String(PERSONA_NAME_MAX_LENGTH)}자 이하로 입력하세요.` })
  .refine(hasNoNulCharacter, { error: DISALLOWED_CHARACTER_MESSAGE });

export const PersonaDescriptionSchema = z
  .string({ error: '설명은 문자열이어야 합니다.' })
  .max(PERSONA_DESCRIPTION_MAX_LENGTH, {
    error: `설명은 ${String(PERSONA_DESCRIPTION_MAX_LENGTH)}자 이하로 입력하세요.`,
  })
  .refine(hasNoNulCharacter, { error: DISALLOWED_CHARACTER_MESSAGE });

export const CreatePersonaRequestSchema = z.strictObject({
  name: PersonaNameSchema,
  description: PersonaDescriptionSchema.default(''),
  isDefault: z.boolean().default(false),
});
// 클라이언트가 보내는 형태 (기본값이 있는 필드는 생략 가능)
export type CreatePersonaRequest = z.input<typeof CreatePersonaRequestSchema>;
// 서버가 파싱한 결과 (기본값 적용, 이름 trim)
export type CreatePersonaInput = z.output<typeof CreatePersonaRequestSchema>;

export const UpdatePersonaRequestSchema = z
  .strictObject({
    name: PersonaNameSchema.optional(),
    description: PersonaDescriptionSchema.optional(),
    isDefault: z.boolean().optional(),
  })
  .refine((v) => v.name !== undefined || v.description !== undefined || v.isDefault !== undefined, {
    error: '변경할 항목이 없습니다.',
  });
export type UpdatePersonaRequest = z.input<typeof UpdatePersonaRequestSchema>;
export type UpdatePersonaInput = z.output<typeof UpdatePersonaRequestSchema>;

export const PersonaSchema = z.object({
  id: PersonaIdSchema,
  name: z.string(),
  description: z.string(),
  isDefault: z.boolean(),
  // 삭제되지 않은 캐릭터에 속한, 삭제되지 않은 대화 수
  sessionCount: z.number().int().nonnegative(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type Persona = z.infer<typeof PersonaSchema>;

export const PersonaListResponseSchema = z.object({
  items: z.array(PersonaSchema).readonly(),
});
export type PersonaListResponse = z.infer<typeof PersonaListResponseSchema>;
