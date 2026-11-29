import { HealthResponseSchema } from '@lcc/shared';
import type { HealthComponents, OptionalComponentHealth } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import { HealthService, aggregateHealth } from '../src/health/health.service.js';
import type { ComponentProbe, OllamaProbePort, OptionalComponentProbe } from '../src/health/probes/component-probe.js';
import { buildEnv, down, healthyComponents, healthyModels, model, ollamaUp, up } from './support.js';

describe('aggregateHealth (전체 상태 집계 규칙)', () => {
  interface Case {
    readonly name: string;
    readonly components: HealthComponents;
    readonly expected: 'ok' | 'degraded' | 'down';
  }

  const CASES: readonly Case[] = [
    { name: '모두 정상이면 ok', components: healthyComponents(), expected: 'ok' },
    { name: 'postgres down이면 down', components: healthyComponents({ postgres: down() }), expected: 'down' },
    {
      name: 'postgres와 kafka가 함께 down이어도 down (postgres가 우선)',
      components: healthyComponents({ postgres: down(), kafka: down() }),
      expected: 'down',
    },
    {
      name: 'postgres와 ollama가 함께 down이어도 down',
      components: healthyComponents({ postgres: down('TIMEOUT'), ollama: down() }),
      expected: 'down',
    },
    { name: 'kafka down이면 degraded', components: healthyComponents({ kafka: down('TIMEOUT') }), expected: 'degraded' },
    { name: 'ollama down이면 degraded', components: healthyComponents({ ollama: down() }), expected: 'degraded' },
    {
      name: 'kafka와 ollama가 모두 down이어도 degraded',
      components: healthyComponents({ kafka: down(), ollama: down() }),
      expected: 'degraded',
    },
    {
      name: '기본 chat 모델이 설치되지 않았으면 degraded',
      components: healthyComponents({
        ollama: ollamaUp([
          model('qwen3-8b', { installed: false, isDefault: true }),
          model('bge-m3', { installed: true, isDefault: true, kind: 'embed' }),
        ]),
      }),
      expected: 'degraded',
    },
    {
      name: '기본 embed 모델이 설치되지 않았으면 degraded',
      components: healthyComponents({
        ollama: ollamaUp([
          model('qwen3-8b', { installed: true, isDefault: true }),
          model('bge-m3', { installed: false, isDefault: true, kind: 'embed' }),
        ]),
      }),
      expected: 'degraded',
    },
    {
      name: '기본이 아닌 모델이 설치되지 않은 것은 상태에 영향이 없다',
      components: healthyComponents({
        ollama: ollamaUp([
          model('qwen3-8b', { installed: true, isDefault: true }),
          model('gemma3-12b', { installed: false, isDefault: false }),
          model('bge-m3', { installed: true, isDefault: true, kind: 'embed' }),
        ]),
      }),
      expected: 'ok',
    },
    {
      name: '모델 목록이 비어 있으면 ok (대조할 기본 모델이 없다)',
      components: healthyComponents({ ollama: ollamaUp([]) }),
      expected: 'ok',
    },
    {
      name: 'reranker down은 M0에서 상태에 영향이 없다',
      components: healthyComponents({ reranker: { status: 'down', provider: 'http', detail: 'x' } }),
      expected: 'ok',
    },
    {
      name: 'imageGenerator not-installed는 상태에 영향이 없다',
      components: healthyComponents({ imageGenerator: { status: 'not-installed', provider: 'mflux' } }),
      expected: 'ok',
    },
    {
      name: 'imageGenerator down + reranker down도 ok',
      components: healthyComponents({
        reranker: { status: 'down', provider: 'onnx' },
        imageGenerator: { status: 'down', provider: 'mflux' },
      }),
      expected: 'ok',
    },
    {
      name: 'ollama down이면 모델 목록이 없어도 degraded',
      components: healthyComponents({ ollama: down('INVALID_RESPONSE') }),
      expected: 'degraded',
    },
  ];

  for (const { name, components, expected } of CASES) {
    it(name, () => {
      expect(aggregateHealth(components)).toBe(expected);
    });
  }
});

// 프로브 대역
function probe<T>(run: (signal: AbortSignal) => Promise<T>): { check: (signal: AbortSignal) => Promise<T> } {
  return { check: run };
}

const neverResolves = (): Promise<never> =>
  new Promise<never>(() => {
    // 응답하지 않는 프로브
  });

function delayed<T>(value: T, ms: number): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve(value);
    }, ms);
  });
}

interface Probes {
  postgres: ComponentProbe;
  kafka: ComponentProbe;
  ollama: OllamaProbePort;
  reranker: OptionalComponentProbe;
  imageGenerator: OptionalComponentProbe;
}

function healthyProbes(): Probes {
  return {
    postgres: probe(() => Promise.resolve(up())),
    kafka: probe(() => Promise.resolve(up())),
    ollama: probe(() => Promise.resolve(ollamaUp(healthyModels()))),
    reranker: probe(() => Promise.resolve<OptionalComponentHealth>({ status: 'disabled', provider: 'noop' })),
    imageGenerator: probe(() => Promise.resolve<OptionalComponentHealth>({ status: 'not-installed', provider: 'mflux', detail: 'tools/x not found' })),
  };
}

function service(probes: Probes, healthTimeoutMs = 100): HealthService {
  return new HealthService(
    probes.postgres,
    probes.kafka,
    probes.ollama,
    probes.reranker,
    probes.imageGenerator,
    buildEnv({ HEALTH_TIMEOUT_MS: String(healthTimeoutMs) }),
  );
}

describe('HealthService.check', () => {
  it('모든 프로브 결과를 모아 ok 응답을 만들고 응답 스키마를 만족한다', async () => {
    const result = await service(healthyProbes()).check();

    expect(result.status).toBe('ok');
    expect(HealthResponseSchema.safeParse(result).success).toBe(true);
    expect(result.components.postgres.status).toBe('up');
    expect(result.components.imageGenerator).toEqual({
      status: 'not-installed',
      provider: 'mflux',
      detail: 'tools/x not found',
    });
  });

  it('checkedAt은 현재 시각의 ISO 8601이다', async () => {
    const before = Date.now();
    const result = await service(healthyProbes()).check();
    const checked = Date.parse(result.checkedAt);
    expect(checked).toBeGreaterThanOrEqual(before);
    expect(checked).toBeLessThanOrEqual(Date.now());
  });

  it('프로브들은 병렬로 실행된다 (총 시간이 합이 아니라 최댓값에 가깝다)', async () => {
    const probes = healthyProbes();
    probes.postgres = probe(() => delayed(up(), 150));
    probes.kafka = probe(() => delayed(up(), 150));
    probes.ollama = probe(() => delayed(ollamaUp(), 150));
    const started = performance.now();

    await service(probes, 1000).check();

    // 순차 실행이면 450ms 이상
    expect(performance.now() - started).toBeLessThan(400);
  });

  it('kafka 프로브가 응답하지 않으면 제한 시간 후 TIMEOUT으로 down 처리하고 degraded가 된다', async () => {
    const probes = healthyProbes();
    probes.kafka = probe(neverResolves);
    const started = performance.now();

    const result = await service(probes, 100).check();

    expect(result.status).toBe('degraded');
    expect(result.components.kafka).toMatchObject({
      status: 'down',
      error: { code: 'TIMEOUT', message: 'kafka: health check timed out' },
    });
    // 다른 컴포넌트는 영향을 받지 않는다
    expect(result.components.postgres.status).toBe('up');
    expect(result.components.ollama.status).toBe('up');
    // 제한 시간(100ms) + 여유(250ms) 안에 응답한다
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('postgres 프로브가 응답하지 않으면 down 응답이 된다', async () => {
    const probes = healthyProbes();
    probes.postgres = probe(neverResolves);

    const result = await service(probes, 100).check();

    expect(result.status).toBe('down');
    expect(result.components.postgres).toMatchObject({ status: 'down', error: { code: 'TIMEOUT' } });
  });

  it('ollama 프로브가 응답하지 않으면 degraded이고 오류 코드는 TIMEOUT이다', async () => {
    const probes = healthyProbes();
    probes.ollama = probe(neverResolves);

    const result = await service(probes, 100).check();

    expect(result.status).toBe('degraded');
    expect(result.components.ollama).toMatchObject({ status: 'down', error: { code: 'TIMEOUT', message: 'ollama: health check timed out' } });
  });

  it('프로브가 예외를 던지면 UNKNOWN으로 down 처리하며 원본 오류 메시지(DSN 등)를 응답에 싣지 않는다', async () => {
    const probes = healthyProbes();
    probes.postgres = probe(() => Promise.reject(new Error('connect failed: postgres://example_user:example-leaked-password@192.0.2.3:5432/lcc')));

    const result = await service(probes).check();

    expect(result.status).toBe('down');
    expect(result.components.postgres).toMatchObject({
      status: 'down',
      error: { code: 'UNKNOWN', message: 'postgres: health check failed' },
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('example-leaked-password');
    expect(serialized).not.toContain('192.0.2.3');
  });

  it('선택 컴포넌트 프로브가 예외를 던져도 전체 응답은 만들어지고 상태에 영향이 없다', async () => {
    const probes = healthyProbes();
    probes.reranker = probe(() => Promise.reject(new Error('reranker exploded with /home/example/secret-path')));
    probes.imageGenerator = probe(neverResolves);

    const result = await service(probes, 100).check();

    expect(result.status).toBe('ok');
    expect(result.components.reranker).toEqual({ status: 'down', provider: 'unknown', detail: 'status check failed' });
    expect(result.components.imageGenerator).toEqual({ status: 'down', provider: 'unknown', detail: 'status check failed' });
    expect(HealthResponseSchema.safeParse(result).success).toBe(true);
    expect(JSON.stringify(result)).not.toContain('/home/example/secret-path');
  });

  it('각 프로브에는 제한 시간이 지나면 중단되는 AbortSignal이 전달된다', async () => {
    const signals: AbortSignal[] = [];
    const probes = healthyProbes();
    probes.kafka = probe((signal) => {
      signals.push(signal);
      return Promise.resolve(up());
    });

    await service(probes, 100).check();

    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    await delayed(undefined, 200);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('여러 번 호출해도 매번 새 결과를 만든다 (상태를 캐시하지 않는다)', async () => {
    let kafkaUp = true;
    const probes = healthyProbes();
    probes.kafka = probe(() => Promise.resolve(kafkaUp ? up() : down('CONNECTION_FAILED')));
    const health = service(probes);

    const first = await health.check();
    kafkaUp = false;
    const second = await health.check();
    kafkaUp = true;
    const third = await health.check();

    expect([first.status, second.status, third.status]).toEqual(['ok', 'degraded', 'ok']);
  });
});
