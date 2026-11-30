import { z } from 'zod';

import { GenerationIdSchema, MessageIdSchema, ModelProfileIdSchema } from './ids.js';
import type { GenerationId, MessageId } from './ids.js';
import { assertNever } from './result.js';
import { DISALLOWED_CHARACTER_MESSAGE, isStorableText } from './internal/text-rules.js';

// 채팅 전송·스트리밍 API 계약.
// - POST /api/sessions/:id/messages (Idempotency-Key 헤더 필수, 202 시작 / 200 같은 요청 재전송)
// - GET /api/generations/:id/stream (SSE: meta → token×N → done | error, cancelled는 I7, blocked는 M7)
// generationId는 assistant 메시지 ID와 같다 (generationIdForMessage).

// 사용자 메시지 최대 길이 (UTF-16 코드 유닛, 다른 .max() 규칙과 같은 단위)
export const CHAT_MESSAGE_MAX_LENGTH = 10_000;

// Idempotency-Key 헤더 형식: 8~128자의 [A-Za-z0-9._:-] (UUID도 통과한다)
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

export const IdempotencyKeySchema = z
  .string({ error: 'Idempotency-Key 헤더가 필요합니다.' })
  .regex(IDEMPOTENCY_KEY_PATTERN, { error: 'Idempotency-Key 헤더 형식이 올바르지 않습니다.' });
export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;

// 메시지 본문. trim 등 변환 없이 원문 그대로 저장한다 (공백뿐인 메시지만 거부)
export const ChatMessageContentSchema = z
  .string({ error: '메시지는 문자열이어야 합니다.' })
  .refine((value) => value.trim() !== '', { error: '메시지를 입력하세요.' })
  .refine((value) => value.length <= CHAT_MESSAGE_MAX_LENGTH, {
    error: `메시지는 ${String(CHAT_MESSAGE_MAX_LENGTH)}자 이하로 입력하세요.`,
  })
  .refine(isStorableText, { error: DISALLOWED_CHARACTER_MESSAGE });

export const SendMessageRequestSchema = z.strictObject({
  content: ChatMessageContentSchema,
});
export type SendMessageRequest = z.infer<typeof SendMessageRequestSchema>;

export const SendMessageResponseSchema = z.object({
  generationId: GenerationIdSchema,
  userMessageId: MessageIdSchema,
  assistantMessageId: MessageIdSchema,
});
export type SendMessageResponse = z.infer<typeof SendMessageResponseSchema>;

// 생성 작업 ID = assistant 메시지 ID (런타임 파싱으로 브랜드를 바꾼다, 단언 없음)
export function generationIdForMessage(id: MessageId): GenerationId {
  return GenerationIdSchema.parse(id);
}

// --- 종료 사유와 실패 코드 (DB CHECK와 SSE 이벤트의 단일 원천) ---

export const FINISH_REASONS = ['stop', 'length'] as const;
export const FinishReasonSchema = z.enum(FINISH_REASONS);
export type FinishReason = z.infer<typeof FinishReasonSchema>;

// messages.error_code 값. 값을 추가하려면 CHECK 제약 교체 마이그레이션이 필요하다
export const GENERATION_ERROR_CODES = [
  'ollama_unavailable',
  'model_not_installed',
  'timeout',
  'interrupted',
  'internal',
] as const;
export const GenerationErrorCodeSchema = z.enum(GENERATION_ERROR_CODES);
export type GenerationErrorCode = z.infer<typeof GenerationErrorCodeSchema>;

// 실패 코드별 사용자 안내 문구. model이 null이면 "이 대화의 모델"로 부른다
export function generationErrorMessage(code: GenerationErrorCode, model: string | null): string {
  switch (code) {
    case 'ollama_unavailable':
      return 'Ollama에 연결할 수 없어 응답을 만들지 못했습니다. Ollama가 실행 중인지 확인하세요.';
    case 'model_not_installed':
      return model === null
        ? '이 대화의 모델이 설치되어 있지 않습니다. `ollama pull`로 설치하거나 다른 모델을 선택하세요.'
        : `모델 ${model}이(가) 설치되어 있지 않습니다. \`ollama pull ${model}\`로 설치하거나 다른 모델을 선택하세요.`;
    case 'timeout':
      return '응답 시간이 초과되었습니다.';
    case 'interrupted':
      return '서버가 다시 시작되어 응답이 중단되었습니다.';
    case 'internal':
      return '응답을 만드는 중 오류가 발생했습니다.';
    default:
      return assertNever(code);
  }
}

// --- SSE 이벤트 데이터 (이벤트 이름은 SSE `event:` 필드) ---

export const GenerationContextInfoSchema = z.object({
  truncated: z.boolean(),
  excludedCount: z.number().int().nonnegative(),
  firstIncludedMessageId: MessageIdSchema.nullable(),
});
export type GenerationContextInfo = z.infer<typeof GenerationContextInfoSchema>;

// 연결마다 첫 이벤트 (id 없음)
export const GenerationMetaEventSchema = z.object({
  generationId: GenerationIdSchema,
  userMessageId: MessageIdSchema,
  assistantMessageId: MessageIdSchema,
  modelProfileId: ModelProfileIdSchema,
  context: GenerationContextInfoSchema,
});
export type GenerationMetaEvent = z.infer<typeof GenerationMetaEventSchema>;

export const GenerationTokenEventSchema = z.object({ text: z.string() });
export type GenerationTokenEvent = z.infer<typeof GenerationTokenEventSchema>;

export const GenerationDoneEventSchema = z.object({
  finishReason: FinishReasonSchema,
  promptTokens: z.number().int().nonnegative().nullable(),
  completionTokens: z.number().int().nonnegative(),
});
export type GenerationDoneEvent = z.infer<typeof GenerationDoneEventSchema>;

export const GenerationErrorEventSchema = z.object({
  code: GenerationErrorCodeSchema,
  message: z.string(),
});
export type GenerationErrorEvent = z.infer<typeof GenerationErrorEventSchema>;

// 정의만 한다: I7(취소)부터 내보낸다
export const GenerationCancelledEventSchema = z.object({});
export type GenerationCancelledEvent = z.infer<typeof GenerationCancelledEventSchema>;

// 정의만 한다: M7(안전 필터)부터 내보낸다
export const GenerationBlockedEventSchema = z.object({ reason: z.string() });
export type GenerationBlockedEvent = z.infer<typeof GenerationBlockedEventSchema>;

export const GENERATION_STREAM_EVENTS = ['meta', 'token', 'done', 'error', 'cancelled', 'blocked'] as const;
export type GenerationStreamEventName = (typeof GENERATION_STREAM_EVENTS)[number];

// SSE `id:` = 버퍼 offset (I7의 Last-Event-ID 재개용으로 예약)
const EventOffsetSchema = z.number().int().nonnegative();

export const GenerationStreamEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('meta'), data: GenerationMetaEventSchema }),
  z.object({ event: z.literal('token'), id: EventOffsetSchema, data: GenerationTokenEventSchema }),
  z.object({ event: z.literal('done'), id: EventOffsetSchema, data: GenerationDoneEventSchema }),
  z.object({ event: z.literal('error'), id: EventOffsetSchema, data: GenerationErrorEventSchema }),
  z.object({ event: z.literal('cancelled'), id: EventOffsetSchema, data: GenerationCancelledEventSchema }),
  z.object({ event: z.literal('blocked'), id: EventOffsetSchema, data: GenerationBlockedEventSchema }),
]);
export type GenerationStreamEvent = z.infer<typeof GenerationStreamEventSchema>;
