import { z } from 'zod';

import { CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT } from './characters.js';
import { FinishReasonSchema, GenerationErrorCodeSchema } from './chat.js';
import { CharacterLangSchema, MessageRoleSchema, MessageStatusSchema } from './enums.js';
import {
  CharacterIdSchema,
  CharacterVersionIdSchema,
  MessageIdSchema,
  ModelProfileIdSchema,
  PersonaIdSchema,
  SessionIdSchema,
} from './ids.js';
import { DISALLOWED_CHARACTER_MESSAGE, isStorableText } from './internal/text-rules.js';

// 대화(세션) API 계약.
// - GET/POST /api/sessions, GET/PATCH/DELETE /api/sessions/:id
// - GET /api/sessions/:id/messages (활성 경로의 최신 페이지, 시간 순, ?before=&limit=)
// 요청/쿼리는 알 수 없는 키를 거부한다 (strictObject → 400, path '').
// 제목·첫 인사·미리보기는 원문(raw)이며 {{char}}/{{user}} 치환은 표시 시점에 클라이언트가 한다 (macros.ts).
// rerank_mode는 M6 전까지 계약에 없다 (PATCH에 보내면 400).

export const SESSION_TITLE_MAX_LENGTH = 80;
export const SESSION_LIST_MAX_LIMIT = 200;
// limit을 생략하면 최대 개수까지 돌려준다 (캐릭터 상세는 생략, 홈은 20)
export const SESSION_LIST_DEFAULT_LIMIT = 200;
// 목록 항목의 마지막 메시지 미리보기 길이 (서버가 원문을 코드 포인트 단위로 자른다)
export const SESSION_MESSAGE_PREVIEW_LENGTH = 200;
// 메시지 페이지 크기 (GET /api/sessions/:id/messages?limit=)
export const SESSION_MESSAGES_DEFAULT_LIMIT = 50;
export const SESSION_MESSAGES_MAX_LIMIT = 200;

// --- 필드 스키마 ---

// 앞뒤 공백을 제거한 뒤 길이를 검사한다. 빈 문자열은 "기본 제목"을 뜻한다.
export const SessionTitleSchema = z
  .string({ error: '제목은 문자열이어야 합니다.' })
  .trim()
  .max(SESSION_TITLE_MAX_LENGTH, { error: `제목은 ${String(SESSION_TITLE_MAX_LENGTH)}자 이하로 입력하세요.` })
  .refine(isStorableText, { error: DISALLOWED_CHARACTER_MESSAGE });

const CHARACTER_VERSION_NO_MESSAGE = '캐릭터 버전 번호가 필요합니다.';
const GREETING_INDEX_MESSAGE = '첫 인사 번호가 올바르지 않습니다.';

// --- 요청 ---

// 생성: 세션은 characterVersionNo가 현재 버전일 때만 그 버전에 고정된다 (다르면 409).
// personaId 생략 = 페르소나 없음 (서버가 기본 페르소나를 고르지 않는다). modelProfileId 생략 = models.yaml defaults.chat.
// greetingIndex 0 = 첫 인사, i ≥ 1 = alternateGreetings[i - 1] (고정 버전 범위를 넘으면 400, path greetingIndex)
export const CreateSessionRequestSchema = z.strictObject({
  characterId: CharacterIdSchema,
  characterVersionNo: z
    .number({ error: CHARACTER_VERSION_NO_MESSAGE })
    .int({ error: CHARACTER_VERSION_NO_MESSAGE })
    .positive({ error: CHARACTER_VERSION_NO_MESSAGE }),
  personaId: PersonaIdSchema.nullable().default(null),
  modelProfileId: ModelProfileIdSchema.optional(),
  greetingIndex: z
    .number({ error: GREETING_INDEX_MESSAGE })
    .int({ error: GREETING_INDEX_MESSAGE })
    .min(0, { error: GREETING_INDEX_MESSAGE })
    .max(CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT, { error: GREETING_INDEX_MESSAGE })
    .default(0),
});
// 클라이언트가 보내는 형태 (기본값이 있는 필드는 생략 가능)
export type CreateSessionRequest = z.input<typeof CreateSessionRequestSchema>;
// 서버가 파싱한 결과 (기본값 적용)
export type CreateSessionInput = z.output<typeof CreateSessionRequestSchema>;

// 제목과 모델만 바꾼다 (last_active_at은 바꾸지 않는다). personaId, rerankMode 등 다른 키는 400.
export const UpdateSessionRequestSchema = z
  .strictObject({
    title: SessionTitleSchema.optional(),
    modelProfileId: ModelProfileIdSchema.optional(),
  })
  .refine((v) => v.title !== undefined || v.modelProfileId !== undefined, {
    error: '변경할 항목이 없습니다.',
  });
export type UpdateSessionRequest = z.input<typeof UpdateSessionRequestSchema>;
export type UpdateSessionInput = z.output<typeof UpdateSessionRequestSchema>;

// --- 쿼리 ---

// 쿼리 limit 스키마. 쿼리 값은 문자열이다. z.coerce 대신 숫자 문자열만 받는다 (1e1, ' 5', 반복 키로 생긴 배열은 400)
function queryLimitSchema(max: number) {
  const message = `limit은 1~${String(max)} 사이의 정수여야 합니다.`;
  return z
    .string({ error: message })
    .regex(/^[0-9]{1,4}$/, { error: message })
    .transform(Number)
    .pipe(z.number().int({ error: message }).min(1, { error: message }).max(max, { error: message }));
}

// GET /api/sessions?characterId=&limit=. 삭제됐거나 없는 캐릭터 ID면 빈 목록이다 (404 아님)
export const SessionListQuerySchema = z.strictObject({
  characterId: CharacterIdSchema.optional(),
  limit: queryLimitSchema(SESSION_LIST_MAX_LIMIT).default(SESSION_LIST_DEFAULT_LIMIT),
});
export type SessionListQuery = z.input<typeof SessionListQuerySchema>;
export type SessionListQueryInput = z.output<typeof SessionListQuerySchema>;

// GET /api/sessions/:id/messages?before=&limit=. 활성 경로의 최신 limit개(기본 50)를 돌려준다.
// before를 주면 그 메시지(활성 경로 위에 있어야 한다, 아니면 400)보다 오래된 메시지를 돌려준다.
export const SessionMessagesQuerySchema = z.strictObject({
  before: MessageIdSchema.optional(),
  limit: queryLimitSchema(SESSION_MESSAGES_MAX_LIMIT).default(SESSION_MESSAGES_DEFAULT_LIMIT),
});
export type SessionMessagesQuery = z.input<typeof SessionMessagesQuerySchema>;
export type SessionMessagesQueryInput = z.output<typeof SessionMessagesQuerySchema>;

// --- 응답 ---

export const SessionCharacterRefSchema = z.object({
  id: CharacterIdSchema,
  name: z.string(),
});
export type SessionCharacterRef = z.infer<typeof SessionCharacterRefSchema>;

// 세션이 고정된 캐릭터 버전. lang은 페르소나가 없을 때 {{user}} 대체 이름을 고르는 데 쓴다.
export const SessionCharacterVersionRefSchema = z.object({
  id: CharacterVersionIdSchema,
  versionNo: z.number().int().positive(),
  lang: CharacterLangSchema,
});
export type SessionCharacterVersionRef = z.infer<typeof SessionCharacterVersionRefSchema>;

export const SessionPersonaRefSchema = z.object({
  id: PersonaIdSchema,
  name: z.string(),
});
export type SessionPersonaRef = z.infer<typeof SessionPersonaRefSchema>;

export const SessionSchema = z.object({
  id: SessionIdSchema,
  // 원문 제목. ''이면 클라이언트가 기본 제목("<캐릭터 이름> · <생성 시각>")을 보여 준다
  title: z.string(),
  character: SessionCharacterRefSchema,
  characterVersion: SessionCharacterVersionRefSchema,
  // 페르소나 없음 또는 삭제된 페르소나 → null
  persona: SessionPersonaRefSchema.nullable(),
  modelProfileId: ModelProfileIdSchema,
  greetingIndex: z.number().int().nonnegative(),
  lastActiveAt: z.iso.datetime({ offset: true }),
  createdAt: z.iso.datetime({ offset: true }),
});
export type Session = z.infer<typeof SessionSchema>;

export const SessionSummarySchema = z.object({
  id: SessionIdSchema,
  title: z.string(),
  character: SessionCharacterRefSchema,
  characterVersion: SessionCharacterVersionRefSchema,
  persona: SessionPersonaRefSchema.nullable(),
  modelProfileId: ModelProfileIdSchema,
  // 활성 경로 마지막 메시지의 원문 앞부분 (최대 SESSION_MESSAGE_PREVIEW_LENGTH 코드 포인트). 메시지가 없으면 null
  lastMessagePreview: z.string().nullable(),
  lastActiveAt: z.iso.datetime({ offset: true }),
  createdAt: z.iso.datetime({ offset: true }),
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

// 삭제되지 않은 캐릭터의 삭제되지 않은 대화를 last_active_at 내림차순(같으면 id 오름차순)으로 담는다
export const SessionListResponseSchema = z.object({
  items: z.array(SessionSummarySchema).readonly(),
});
export type SessionListResponse = z.infer<typeof SessionListResponseSchema>;

// 메시지 응답. 토큰 수와 피드백은 아직 내보내지 않는다 (M2/M3에서 필드 추가)
export const SessionMessageSchema = z.object({
  id: MessageIdSchema,
  parentId: MessageIdSchema.nullable(),
  role: MessageRoleSchema,
  // 원문 (매크로 치환 전)
  content: z.string(),
  status: MessageStatusSchema,
  modelProfileId: ModelProfileIdSchema.nullable(),
  // 완료된 assistant 응답의 종료 사유 (그 외 null). 'length'면 최대 길이에서 끊긴 응답이다.
  // 서버는 항상 보낸다. default(null)은 I6a 이전 형태의 응답(필드 없음)을 읽는 클라이언트 호환용이다
  finishReason: FinishReasonSchema.nullable().default(null),
  // 실패(failed) 메시지의 실패 코드 (그 외 null)
  errorCode: GenerationErrorCodeSchema.nullable().default(null),
  createdAt: z.iso.datetime({ offset: true }),
  editedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type SessionMessage = z.infer<typeof SessionMessageSchema>;

// 활성 경로의 한 페이지를 루트 쪽부터 시간 순으로 담는다 (페이지 안에서 오래된 것이 먼저).
// nextBefore = 더 오래된 페이지를 읽을 before 값 (items[0].id). 루트까지 다 읽었으면 null.
// nextBefore의 default(null)은 필드가 없는 이전 형태 응답과의 호환용이다 (서버는 항상 보낸다)
export const SessionMessageListResponseSchema = z.object({
  items: z.array(SessionMessageSchema).readonly(),
  nextBefore: MessageIdSchema.nullable().default(null),
});
export type SessionMessageListResponse = z.infer<typeof SessionMessageListResponseSchema>;
