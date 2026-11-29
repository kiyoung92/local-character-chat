import { describe, expect, it } from 'vitest';

import {
  ComponentHealthSchema,
  HEALTH_ERROR_CODES,
  HEALTH_STATUSES,
  HealthResponseSchema,
  OllamaHealthSchema,
  OptionalComponentHealthSchema,
} from '../src/index.js';

function okResponse(): Record<string, unknown> {
  return {
    status: 'ok',
    checkedAt: '2026-11-29T12:00:00.000Z',
    components: {
      postgres: { status: 'up', latencyMs: 3 },
      kafka: { status: 'up', latencyMs: 12 },
      ollama: {
        status: 'up',
        latencyMs: 8,
        version: '0.30.1',
        models: [
          { profileId: 'qwen3-8b', model: 'qwen3:8b', kind: 'chat', installed: true, isDefault: true },
          { profileId: 'bge-m3', model: 'bge-m3', kind: 'embed', installed: true, isDefault: true },
        ],
      },
      reranker: { status: 'disabled', provider: 'noop' },
      imageGenerator: { status: 'not-installed', provider: 'mflux', detail: 'tools/image-gen/.venv/bin/mflux not found' },
    },
  };
}

// 응답 객체에서 components 레코드를 안전하게 꺼낸다
function componentsOf(response: Record<string, unknown>): Record<string, unknown> {
  const components = response['components'];
  if (typeof components !== 'object' || components === null) {
    throw new Error('components is missing');
  }
  return { ...components };
}

function downComponent(code: string): Record<string, unknown> {
  return { status: 'down', latencyMs: 2000, error: { code, message: 'kafka: health check timed out' } };
}

describe('HealthResponseSchema', () => {
  it('ok 응답을 받아들인다', () => {
    const parsed = HealthResponseSchema.parse(okResponse());
    expect(parsed.status).toBe('ok');
    expect(parsed.components.ollama.status).toBe('up');
  });

  it('degraded(kafka down)와 down(postgres down) 응답을 받아들인다', () => {
    const degraded = okResponse();
    degraded['status'] = 'degraded';
    degraded['components'] = { ...componentsOf(okResponse()), kafka: downComponent('TIMEOUT') };
    expect(HealthResponseSchema.safeParse(degraded).success).toBe(true);
  });

  it('상태 값과 오류 코드는 계약에 정의된 값만 허용한다', () => {
    expect(HEALTH_STATUSES).toEqual(['ok', 'degraded', 'down']);
    expect(HEALTH_ERROR_CODES).toEqual(['TIMEOUT', 'CONNECTION_FAILED', 'INVALID_RESPONSE', 'UNKNOWN']);
    expect(HealthResponseSchema.safeParse({ ...okResponse(), status: 'unknown' }).success).toBe(false);
    expect(ComponentHealthSchema.safeParse(downComponent('NOPE')).success).toBe(false);
  });

  it('checkedAt은 오프셋이 있는 ISO 8601이어야 한다', () => {
    expect(HealthResponseSchema.safeParse({ ...okResponse(), checkedAt: '2026-11-29T12:00:00+09:00' }).success).toBe(true);
    expect(HealthResponseSchema.safeParse({ ...okResponse(), checkedAt: 'now' }).success).toBe(false);
    expect(HealthResponseSchema.safeParse({ ...okResponse(), checkedAt: '2026-11-29' }).success).toBe(false);
  });

  it('필수 컴포넌트가 하나라도 빠지면 거부한다', () => {
    for (const name of ['postgres', 'kafka', 'ollama', 'reranker', 'imageGenerator']) {
      const components = Object.fromEntries(Object.entries(componentsOf(okResponse())).filter(([key]) => key !== name));
      expect(HealthResponseSchema.safeParse({ ...okResponse(), components }).success, name).toBe(false);
    }
  });
});

describe('ComponentHealthSchema', () => {
  it('up은 latencyMs만, down은 latencyMs와 error를 요구한다', () => {
    expect(ComponentHealthSchema.safeParse({ status: 'up', latencyMs: 0 }).success).toBe(true);
    expect(ComponentHealthSchema.safeParse({ status: 'down', latencyMs: 5 }).success).toBe(false);
    expect(ComponentHealthSchema.safeParse(downComponent('CONNECTION_FAILED')).success).toBe(true);
  });

  it('음수 지연 시간과 알 수 없는 status를 거부한다', () => {
    expect(ComponentHealthSchema.safeParse({ status: 'up', latencyMs: -1 }).success).toBe(false);
    expect(ComponentHealthSchema.safeParse({ status: 'degraded', latencyMs: 1 }).success).toBe(false);
  });
});

describe('OllamaHealthSchema', () => {
  it('up은 version과 models가 필수다', () => {
    expect(OllamaHealthSchema.safeParse({ status: 'up', latencyMs: 1 }).success).toBe(false);
    expect(OllamaHealthSchema.safeParse({ status: 'up', latencyMs: 1, version: '', models: [] }).success).toBe(false);
    expect(OllamaHealthSchema.safeParse({ status: 'up', latencyMs: 1, version: '1.0.0', models: [] }).success).toBe(true);
  });

  it('down은 일반 컴포넌트와 같은 형식이다', () => {
    expect(OllamaHealthSchema.safeParse(downComponent('CONNECTION_FAILED')).success).toBe(true);
  });

  it('모델 항목은 프로필 ID 슬러그, 종류, 불리언 플래그를 검증한다', () => {
    const base = { status: 'up', latencyMs: 1, version: '1.0.0' };
    const model = { profileId: 'qwen3-8b', model: 'qwen3:8b', kind: 'chat', installed: false, isDefault: true };
    expect(OllamaHealthSchema.safeParse({ ...base, models: [model] }).success).toBe(true);
    expect(OllamaHealthSchema.safeParse({ ...base, models: [{ ...model, profileId: 'Bad Id' }] }).success).toBe(false);
    expect(OllamaHealthSchema.safeParse({ ...base, models: [{ ...model, kind: 'image' }] }).success).toBe(false);
    expect(OllamaHealthSchema.safeParse({ ...base, models: [{ ...model, installed: 'yes' }] }).success).toBe(false);
  });
});

describe('OptionalComponentHealthSchema', () => {
  it('상태 4종과 선택적 detail을 허용한다', () => {
    for (const status of ['disabled', 'not-installed', 'up', 'down']) {
      expect(OptionalComponentHealthSchema.safeParse({ status, provider: 'noop' }).success, status).toBe(true);
    }
    expect(OptionalComponentHealthSchema.safeParse({ status: 'disabled', provider: 'noop', detail: 'x' }).success).toBe(true);
  });

  it('provider는 비어 있을 수 없고 알 수 없는 상태는 거부한다', () => {
    expect(OptionalComponentHealthSchema.safeParse({ status: 'disabled', provider: '' }).success).toBe(false);
    expect(OptionalComponentHealthSchema.safeParse({ status: 'enabled', provider: 'noop' }).success).toBe(false);
  });
});
