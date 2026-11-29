import { describe, expectTypeOf, it } from 'vitest';

import type {
  ComponentDown,
  ComponentHealth,
  ComponentUp,
  HealthErrorCode,
  HealthResponse,
  HealthStatus,
  ModelProfileId,
  OllamaHealth,
  OllamaModelStatus,
  OllamaUp,
  OptionalComponentHealth,
  OptionalComponentStatus,
} from '../src/index.js';

describe('헬스 응답 타입', () => {
  it('상태와 오류 코드는 리터럴 유니온이다', () => {
    expectTypeOf<HealthStatus>().toEqualTypeOf<'ok' | 'degraded' | 'down'>();
    expectTypeOf<HealthErrorCode>().toEqualTypeOf<'TIMEOUT' | 'CONNECTION_FAILED' | 'INVALID_RESPONSE' | 'UNKNOWN'>();
    expectTypeOf<OptionalComponentStatus>().toEqualTypeOf<'disabled' | 'not-installed' | 'up' | 'down'>();
  });

  it('컴포넌트 상태는 up/down 판별 유니온이며 down에만 error가 있다', () => {
    expectTypeOf<ComponentHealth>().toEqualTypeOf<ComponentUp | ComponentDown>();
    expectTypeOf<ComponentUp['status']>().toEqualTypeOf<'up'>();
    expectTypeOf<ComponentDown['status']>().toEqualTypeOf<'down'>();
    expectTypeOf<ComponentDown['error']['code']>().toEqualTypeOf<HealthErrorCode>();
    expectTypeOf<ComponentUp>().not.toHaveProperty('error');
  });

  it('status로 좁히면 down에서만 error에 접근할 수 있다', () => {
    function describeComponent(component: ComponentHealth): string {
      if (component.status === 'down') {
        expectTypeOf(component).toEqualTypeOf<ComponentDown>();
        return component.error.message;
      }
      expectTypeOf(component).toEqualTypeOf<ComponentUp>();
      return 'up';
    }
    expectTypeOf(describeComponent).returns.toBeString();
  });

  it('ollama up은 version과 모델 목록을 가진다', () => {
    expectTypeOf<OllamaHealth>().toEqualTypeOf<OllamaUp | ComponentDown>();
    expectTypeOf<OllamaUp['version']>().toBeString();
    expectTypeOf<OllamaUp['models']>().toEqualTypeOf<OllamaModelStatus[]>();
    expectTypeOf<OllamaModelStatus['profileId']>().toEqualTypeOf<ModelProfileId>();
    expectTypeOf<OllamaModelStatus['kind']>().toEqualTypeOf<'chat' | 'embed'>();
    expectTypeOf<OllamaModelStatus['installed']>().toBeBoolean();
    expectTypeOf<OllamaModelStatus['isDefault']>().toBeBoolean();
  });

  it('선택 컴포넌트의 detail은 생략할 수 있다', () => {
    expectTypeOf<OptionalComponentHealth['provider']>().toBeString();
    expectTypeOf<OptionalComponentHealth['detail']>().toEqualTypeOf<string | undefined>();
  });

  it('HealthResponse의 구조', () => {
    expectTypeOf<HealthResponse['status']>().toEqualTypeOf<HealthStatus>();
    expectTypeOf<HealthResponse['checkedAt']>().toBeString();
    expectTypeOf<HealthResponse['components']['postgres']>().toEqualTypeOf<ComponentHealth>();
    expectTypeOf<HealthResponse['components']['kafka']>().toEqualTypeOf<ComponentHealth>();
    expectTypeOf<HealthResponse['components']['ollama']>().toEqualTypeOf<OllamaHealth>();
    expectTypeOf<HealthResponse['components']['reranker']>().toEqualTypeOf<OptionalComponentHealth>();
    expectTypeOf<HealthResponse['components']['imageGenerator']>().toEqualTypeOf<OptionalComponentHealth>();
    expectTypeOf<keyof HealthResponse['components']>().toEqualTypeOf<
      'postgres' | 'kafka' | 'ollama' | 'reranker' | 'imageGenerator'
    >();
  });

  it('알 수 없는 상태 문자열은 HealthStatus에 대입할 수 없다', () => {
    // @ts-expect-error 계약에 없는 상태 값이다
    const invalid: HealthStatus = 'healthy';
    expectTypeOf(invalid).toBeString();
  });
});
