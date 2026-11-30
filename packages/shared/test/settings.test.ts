import { describe, expect, it } from 'vitest';

import { API_ERROR_CODES, ApiErrorSchema, APP_SETTINGS_SCHEMAS, APP_SETTING_KEYS, RerankerSettingsSchema } from '../src/index.js';

describe('RerankerSettingsSchema', () => {
  it('빈 객체에 설계 기본값을 채운다', () => {
    expect(RerankerSettingsSchema.parse({})).toEqual({
      enabled: false,
      provider: 'noop',
      candidates: 20,
      topK: 6,
      timeoutMs: 600,
    });
  });

  it('범위를 벗어난 값을 거부한다', () => {
    expect(RerankerSettingsSchema.safeParse({ candidates: 0 }).success).toBe(false);
    expect(RerankerSettingsSchema.safeParse({ candidates: 101 }).success).toBe(false);
    expect(RerankerSettingsSchema.safeParse({ timeoutMs: 49 }).success).toBe(false);
    expect(RerankerSettingsSchema.safeParse({ timeoutMs: 10_001 }).success).toBe(false);
    expect(RerankerSettingsSchema.safeParse({ provider: 'cohere' }).success).toBe(false);
  });

  it('topK가 candidates보다 크면 topK 경로로 거부한다', () => {
    const result = RerankerSettingsSchema.safeParse({ candidates: 5, topK: 6 });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['topK']);
    expect(RerankerSettingsSchema.safeParse({ candidates: 6, topK: 6 }).success).toBe(true);
  });
});

describe('APP_SETTINGS_SCHEMAS', () => {
  it('모든 설정 키에 스키마가 있다', () => {
    expect(Object.keys(APP_SETTINGS_SCHEMAS).sort()).toEqual([...APP_SETTING_KEYS].sort());
  });
});

describe('ApiErrorSchema', () => {
  it('details가 있거나 없는 오류 응답을 받아들인다', () => {
    expect(ApiErrorSchema.safeParse({ error: { code: 'INTERNAL', message: 'Internal server error' } }).success).toBe(true);
    expect(
      ApiErrorSchema.safeParse({
        error: { code: 'VALIDATION_FAILED', message: 'x', details: [{ path: 'a.b', message: 'required' }] },
      }).success,
    ).toBe(true);
  });

  it('code가 비었거나 details 항목 형식이 틀리면 거부한다', () => {
    expect(ApiErrorSchema.safeParse({ error: { code: '', message: 'x' } }).success).toBe(false);
    expect(ApiErrorSchema.safeParse({ error: { code: 'X', message: 'x', details: [{ path: 1, message: 'm' }] } }).success).toBe(false);
    expect(ApiErrorSchema.safeParse({ code: 'X', message: 'x' }).success).toBe(false);
  });

  it('서버가 쓰는 오류 코드 상수를 공개한다', () => {
    expect(API_ERROR_CODES).toEqual({
      VALIDATION_FAILED: 'VALIDATION_FAILED',
      RESPONSE_VALIDATION_FAILED: 'RESPONSE_VALIDATION_FAILED',
      INTERNAL: 'INTERNAL',
      MISDIRECTED_REQUEST: 'MISDIRECTED_REQUEST',
      FORBIDDEN: 'FORBIDDEN',
      UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
      NOT_FOUND: 'NOT_FOUND',
      CONFLICT: 'CONFLICT',
      GENERATION_IN_PROGRESS: 'GENERATION_IN_PROGRESS',
      CONTEXT_OVERFLOW: 'CONTEXT_OVERFLOW',
      IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',
      MODEL_NOT_AVAILABLE: 'MODEL_NOT_AVAILABLE',
      GENERATION_NOT_FOUND: 'GENERATION_NOT_FOUND',
      TOO_MANY_REQUESTS: 'TOO_MANY_REQUESTS',
      SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
    });
  });
});
