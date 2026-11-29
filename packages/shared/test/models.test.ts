import { describe, expect, it } from 'vitest';

import { MODEL_OLLAMA_STATUSES, ModelListItemSchema, ModelListResponseSchema } from '../src/index.js';

// GET /api/models 응답 계약 (AC19, AC20)

const item = {
  profileId: 'qwen3-8b',
  model: 'qwen3:8b',
  kind: 'chat',
  purposes: ['chat', 'summarize'],
  installed: true,
  isDefault: true,
} as const;

describe('MODEL_OLLAMA_STATUSES', () => {
  it('up과 down이다', () => {
    expect(MODEL_OLLAMA_STATUSES).toEqual(['up', 'down']);
  });
});

describe('ModelListItemSchema', () => {
  it('chat 항목을 통과시킨다', () => {
    expect(ModelListItemSchema.parse(item)).toEqual(item);
  });

  it('embed 항목은 purposes가 빈 배열이다', () => {
    const embed = { ...item, profileId: 'bge-m3', model: 'bge-m3', kind: 'embed', purposes: [] };
    expect(ModelListItemSchema.safeParse(embed).success).toBe(true);
  });

  it('installed는 true, false, null(Ollama 장애로 알 수 없음)을 허용하고 그 외는 거부한다', () => {
    for (const installed of [true, false, null]) {
      expect(ModelListItemSchema.safeParse({ ...item, installed }).success).toBe(true);
    }
    expect(ModelListItemSchema.safeParse({ ...item, installed: 'yes' }).success).toBe(false);
    expect(ModelListItemSchema.safeParse({ ...item, installed: undefined }).success).toBe(false);
  });

  it('image 종류는 거부한다 (Ollama 프로필만)', () => {
    expect(ModelListItemSchema.safeParse({ ...item, kind: 'image' }).success).toBe(false);
  });

  it('알 수 없는 용도와 빈 model을 거부한다', () => {
    expect(ModelListItemSchema.safeParse({ ...item, purposes: ['rerank'] }).success).toBe(false);
    expect(ModelListItemSchema.safeParse({ ...item, model: '' }).success).toBe(false);
  });

  it('프로필 ID 형식이 잘못되면 거부한다', () => {
    expect(ModelListItemSchema.safeParse({ ...item, profileId: '' }).success).toBe(false);
  });
});

describe('ModelListResponseSchema', () => {
  it('up 응답을 통과시킨다', () => {
    const body = { ollama: { status: 'up' }, defaultChatProfileId: 'qwen3-8b', items: [item] };
    expect(ModelListResponseSchema.parse(body)).toEqual(body);
  });

  it('down 응답(모든 installed null)을 통과시킨다', () => {
    const body = { ollama: { status: 'down' }, defaultChatProfileId: 'qwen3-8b', items: [{ ...item, installed: null }] };
    expect(ModelListResponseSchema.safeParse(body).success).toBe(true);
  });

  it('알 수 없는 상태, defaultChatProfileId 누락, items 누락을 거부한다', () => {
    expect(ModelListResponseSchema.safeParse({ ollama: { status: 'degraded' }, defaultChatProfileId: 'qwen3-8b', items: [] }).success).toBe(false);
    expect(ModelListResponseSchema.safeParse({ ollama: { status: 'up' }, items: [] }).success).toBe(false);
    expect(ModelListResponseSchema.safeParse({ ollama: { status: 'up' }, defaultChatProfileId: 'qwen3-8b' }).success).toBe(false);
  });
});
