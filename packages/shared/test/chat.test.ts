import { v4 as uuidv4, v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';

import {
  CHAT_MESSAGE_MAX_LENGTH,
  FINISH_REASONS,
  GENERATION_ERROR_CODES,
  GENERATION_STREAM_EVENTS,
  GenerationBlockedEventSchema,
  GenerationCancelledEventSchema,
  GenerationDoneEventSchema,
  GenerationErrorCodeSchema,
  GenerationErrorEventSchema,
  GenerationMetaEventSchema,
  GenerationStreamEventSchema,
  GenerationTokenEventSchema,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENCY_KEY_PATTERN,
  IdempotencyKeySchema,
  MessageIdSchema,
  SendMessageRequestSchema,
  SendMessageResponseSchema,
  generationErrorMessage,
  generationIdForMessage,
} from '../src/index.js';

// 채팅 전송·스트리밍 계약 (AC2, AC5, AC11, AC12, AC13): 키 형식, 본문 규칙, SSE 이벤트 스키마, 실패 문구

const DISALLOWED = '사용할 수 없는 문자가 포함되어 있습니다.';

function firstIssueMessage(input: unknown): string | undefined {
  const result = SendMessageRequestSchema.safeParse(input);
  return result.success ? undefined : result.error.issues[0]?.message;
}

describe('상수', () => {
  it('메시지 최대 10,000자, 키 헤더 이름은 소문자 idempotency-key', () => {
    expect(CHAT_MESSAGE_MAX_LENGTH).toBe(10_000);
    expect(IDEMPOTENCY_KEY_HEADER).toBe('idempotency-key');
    expect(IDEMPOTENCY_KEY_PATTERN.source).toBe('^[A-Za-z0-9._:-]{8,128}$');
  });

  it('종료 사유와 실패 코드 목록 (DB CHECK의 원천)', () => {
    expect([...FINISH_REASONS]).toEqual(['stop', 'length']);
    expect([...GENERATION_ERROR_CODES]).toEqual([
      'ollama_unavailable',
      'model_not_installed',
      'timeout',
      'interrupted',
      'internal',
    ]);
    expect([...GENERATION_STREAM_EVENTS]).toEqual(['meta', 'token', 'done', 'error', 'cancelled', 'blocked']);
  });
});

describe('IdempotencyKeySchema (AC2)', () => {
  it('8자와 128자는 허용하고 7자와 129자는 거부한다', () => {
    expect(IdempotencyKeySchema.safeParse('a'.repeat(7)).success).toBe(false);
    expect(IdempotencyKeySchema.safeParse('a'.repeat(8)).success).toBe(true);
    expect(IdempotencyKeySchema.safeParse('a'.repeat(128)).success).toBe(true);
    expect(IdempotencyKeySchema.safeParse('a'.repeat(129)).success).toBe(false);
  });

  it('UUID와 허용 문자(. _ : -)를 통과시킨다', () => {
    expect(IdempotencyKeySchema.safeParse(uuidv4()).success).toBe(true);
    expect(IdempotencyKeySchema.safeParse('example.key_1:2-3').success).toBe(true);
  });

  it.each([
    ['공백', 'example key 1'],
    ['슬래시', 'example/key/1'],
    ['한글', '예시예시예시예시예시'],
    ['개행', 'example-key\n1'],
    ['쉼표(중복 헤더를 Node가 ", "로 이은 값)', 'example-key-1, example-key-2'],
    ['빈 문자열', ''],
  ])('허용되지 않는 문자(%s)는 거부한다', (_label, value) => {
    expect(IdempotencyKeySchema.safeParse(value).success).toBe(false);
  });

  it('값이 없거나 문자열이 아니면 Korean 안내 메시지로 거부한다', () => {
    const missing = IdempotencyKeySchema.safeParse(undefined);
    expect(missing.success).toBe(false);
    expect(missing.error?.issues[0]?.message).toBe('Idempotency-Key 헤더가 필요합니다.');
    const malformed = IdempotencyKeySchema.safeParse('short');
    expect(malformed.error?.issues[0]?.message).toBe('Idempotency-Key 헤더 형식이 올바르지 않습니다.');
  });
});

describe('SendMessageRequestSchema (AC5)', () => {
  it('정상 본문은 원문 그대로 통과한다 (앞뒤 공백·개행을 지우지 않는다)', () => {
    const content = '  안녕하세요 \n 예시 메시지  ';
    expect(SendMessageRequestSchema.parse({ content })).toEqual({ content });
  });

  it('빈 문자열과 공백뿐인 문자열은 "메시지를 입력하세요."로 거부한다', () => {
    for (const content of ['', ' ', '   \n\t ']) {
      expect(firstIssueMessage({ content }), JSON.stringify(content)).toBe('메시지를 입력하세요.');
    }
  });

  it('10,000자는 허용하고 10,001자는 길이 오류로 거부한다', () => {
    expect(SendMessageRequestSchema.safeParse({ content: 'a'.repeat(10_000) }).success).toBe(true);
    expect(firstIssueMessage({ content: 'a'.repeat(10_001) })).toBe('메시지는 10000자 이하로 입력하세요.');
  });

  it('NUL과 짝 없는 서로게이트는 거부한다', () => {
    expect(firstIssueMessage({ content: 'a\u0000b' })).toBe(DISALLOWED);
    expect(firstIssueMessage({ content: 'a\uD800b' })).toBe(DISALLOWED);
    expect(firstIssueMessage({ content: 'a\uDC00' })).toBe(DISALLOWED);
  });

  it('짝이 맞는 서로게이트(이모지)와 개행·탭은 허용한다', () => {
    expect(SendMessageRequestSchema.safeParse({ content: '😀\n\t😀' }).success).toBe(true);
  });

  it('알 수 없는 키, content 누락, 문자열이 아닌 content는 거부한다', () => {
    expect(SendMessageRequestSchema.safeParse({ content: '안녕', extra: 1 }).success).toBe(false);
    expect(SendMessageRequestSchema.safeParse({}).success).toBe(false);
    expect(SendMessageRequestSchema.safeParse({ content: 1 }).success).toBe(false);
    expect(firstIssueMessage({ content: 1 })).toBe('메시지는 문자열이어야 합니다.');
    expect(SendMessageRequestSchema.safeParse(null).success).toBe(false);
  });
});

describe('SendMessageResponseSchema, generationIdForMessage', () => {
  it('세 ID가 모두 UUID여야 한다', () => {
    const id = uuidv7();
    expect(SendMessageResponseSchema.safeParse({ generationId: id, userMessageId: id, assistantMessageId: id }).success).toBe(true);
    expect(SendMessageResponseSchema.safeParse({ generationId: id, userMessageId: 'x', assistantMessageId: id }).success).toBe(false);
  });

  it('generationIdForMessage는 같은 UUID 문자열을 돌려준다', () => {
    const messageId = MessageIdSchema.parse(uuidv7());
    expect(generationIdForMessage(messageId)).toBe(messageId);
  });
});

describe('generationErrorMessage (AC13)', () => {
  it('코드마다 정해진 한국어 문구를 돌려준다', () => {
    expect(generationErrorMessage('ollama_unavailable', 'qwen3:8b')).toBe(
      'Ollama에 연결할 수 없어 응답을 만들지 못했습니다. Ollama가 실행 중인지 확인하세요.',
    );
    expect(generationErrorMessage('timeout', null)).toBe('응답 시간이 초과되었습니다.');
    expect(generationErrorMessage('interrupted', null)).toBe('서버가 다시 시작되어 응답이 중단되었습니다.');
    expect(generationErrorMessage('internal', null)).toBe('응답을 만드는 중 오류가 발생했습니다.');
  });

  it('model_not_installed는 모델 이름과 pull 안내를 넣고, 모델이 없으면 일반 문구를 쓴다', () => {
    expect(generationErrorMessage('model_not_installed', 'qwen3:8b')).toBe(
      '모델 qwen3:8b이(가) 설치되어 있지 않습니다. `ollama pull qwen3:8b`로 설치하거나 다른 모델을 선택하세요.',
    );
    expect(generationErrorMessage('model_not_installed', null)).toBe(
      '이 대화의 모델이 설치되어 있지 않습니다. `ollama pull`로 설치하거나 다른 모델을 선택하세요.',
    );
  });

  it('모든 코드가 비어 있지 않은 문구를 가지며 서로 다르다', () => {
    const messages = GENERATION_ERROR_CODES.map((code) => generationErrorMessage(code, 'example-model:1b'));
    for (const message of messages) {
      expect(message.length).toBeGreaterThan(0);
    }
    expect(new Set(messages).size).toBe(GENERATION_ERROR_CODES.length);
  });

  it('GenerationErrorCodeSchema는 목록의 값만 받는다', () => {
    for (const code of GENERATION_ERROR_CODES) {
      expect(GenerationErrorCodeSchema.safeParse(code).success).toBe(true);
    }
    expect(GenerationErrorCodeSchema.safeParse('cancelled').success).toBe(false);
  });
});

describe('SSE 이벤트 데이터 스키마 (AC11, AC12)', () => {
  const meta = {
    generationId: uuidv7(),
    userMessageId: uuidv7(),
    assistantMessageId: uuidv7(),
    modelProfileId: 'qwen3-8b',
    context: { truncated: false, excludedCount: 0, firstIncludedMessageId: null },
  };

  it('meta: 모든 필드가 있어야 하고 firstIncludedMessageId는 null 허용', () => {
    expect(GenerationMetaEventSchema.safeParse(meta).success).toBe(true);
    expect(
      GenerationMetaEventSchema.safeParse({
        ...meta,
        context: { truncated: true, excludedCount: 3, firstIncludedMessageId: uuidv7() },
      }).success,
    ).toBe(true);
    expect(GenerationMetaEventSchema.safeParse({ ...meta, context: { truncated: true } }).success).toBe(false);
    expect(GenerationMetaEventSchema.safeParse({ ...meta, modelProfileId: '' }).success).toBe(false);
    expect(
      GenerationMetaEventSchema.safeParse({ ...meta, context: { ...meta.context, excludedCount: -1 } }).success,
    ).toBe(false);
  });

  it('token / done / error / cancelled / blocked', () => {
    expect(GenerationTokenEventSchema.safeParse({ text: '' }).success).toBe(true);
    expect(GenerationTokenEventSchema.safeParse({}).success).toBe(false);
    expect(GenerationDoneEventSchema.safeParse({ finishReason: 'length', promptTokens: null, completionTokens: 0 }).success).toBe(true);
    expect(GenerationDoneEventSchema.safeParse({ finishReason: 'stop', promptTokens: 1.5, completionTokens: 0 }).success).toBe(false);
    expect(GenerationDoneEventSchema.safeParse({ finishReason: 'other', promptTokens: 1, completionTokens: 0 }).success).toBe(false);
    expect(GenerationErrorEventSchema.safeParse({ code: 'timeout', message: '시간 초과' }).success).toBe(true);
    expect(GenerationErrorEventSchema.safeParse({ code: 'unknown', message: 'x' }).success).toBe(false);
    expect(GenerationCancelledEventSchema.safeParse({}).success).toBe(true);
    expect(GenerationBlockedEventSchema.safeParse({ reason: 'example' }).success).toBe(true);
  });

  it('GenerationStreamEventSchema: meta는 id가 없고 나머지는 offset id가 필요하다', () => {
    expect(GenerationStreamEventSchema.safeParse({ event: 'meta', data: meta }).success).toBe(true);
    expect(GenerationStreamEventSchema.safeParse({ event: 'token', id: 0, data: { text: 'a' } }).success).toBe(true);
    expect(GenerationStreamEventSchema.safeParse({ event: 'token', data: { text: 'a' } }).success).toBe(false);
    expect(GenerationStreamEventSchema.safeParse({ event: 'token', id: -1, data: { text: 'a' } }).success).toBe(false);
    expect(
      GenerationStreamEventSchema.safeParse({
        event: 'done',
        id: 3,
        data: { finishReason: 'stop', promptTokens: 4, completionTokens: 3 },
      }).success,
    ).toBe(true);
    expect(GenerationStreamEventSchema.safeParse({ event: 'unknown', id: 0, data: {} }).success).toBe(false);
  });
});
