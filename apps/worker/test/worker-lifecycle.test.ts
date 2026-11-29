import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BOOT_FAILURE_CLEANUP_STEP_TIMEOUT_MS,
  HEARTBEAT_INTERVAL_MS,
  SHUTDOWN_STEP_TIMEOUT_MS,
  WorkerBootError,
  WorkerLifecycleService,
} from '../src/lifecycle/worker-lifecycle.service.js';
import { PINO_LEVEL, captureLogger, createFakeDb, createFakeKafka, desiredTopic } from './support.js';
import type { FakeKafkaBehavior } from './support.js';

// AC12: 부팅 점검 순서, 하트비트 유지/해제, 종료 순서 (Kafka admin/producer -> pg 풀)

const TOPICS = [desiredTopic('a.v1'), desiredTopic('a.v1.dlq')];

interface Harness {
  readonly service: WorkerLifecycleService;
  readonly events: string[];
  readonly records: ReturnType<typeof captureLogger>['records'];
  readonly created: { producers: number; admins: number };
}

function build(
  options: { readonly kafka?: FakeKafkaBehavior; readonly queryError?: Error; readonly queryGate?: () => Promise<void> } = {},
): Harness {
  const events: string[] = [];
  const { logger, records } = captureLogger();
  const { kafka, created } = createFakeKafka(events, options.kafka);
  const { db } = createFakeDb(events, {
    ...(options.queryError === undefined ? {} : { queryError: options.queryError }),
    ...(options.queryGate === undefined ? {} : { queryGate: options.queryGate }),
  });
  return { service: new WorkerLifecycleService(db, kafka, TOPICS, logger), events, records, created };
}

// 외부에서 완료/실패시킬 수 있는 promise
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void; readonly reject: (error: Error) => void } {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function catchError(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected rejection');
}

afterEach(() => {
  vi.useRealTimers();
});

describe('WorkerLifecycleService.start', () => {
  it('postgres -> producer -> admin -> 토픽 확인 순서로 점검하고 ready 로그를 남긴다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, events, records } = build({ kafka: { existingTopics: ['a.v1', 'a.v1.dlq'] } });

    await service.start();

    expect(events).toEqual(['pg.query', 'producer.connect', 'admin.connect', 'admin.listTopics']);
    expect(service.isRunning).toBe(true);
    const ready = records.find((record) => record.msg === 'worker ready');
    expect(ready).toMatchObject({ level: PINO_LEVEL.info, fields: { topics: 2, missingTopics: 0 } });
    await service.stop();
  });

  it('Postgres 점검은 SELECT 1이다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const events: string[] = [];
    const { logger } = captureLogger();
    const { kafka } = createFakeKafka(events);
    const { db, queries } = createFakeDb(events);

    const service = new WorkerLifecycleService(db, kafka, TOPICS, logger);
    await service.start();

    expect(queries).toEqual(['SELECT 1']);
    await service.stop();
  });

  it('누락된 토픽이 있으면 이름을 담아 경고하지만 부팅은 계속한다 (치명적이지 않다)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, records } = build({ kafka: { existingTopics: ['a.v1'] } });

    await service.start();

    const warning = records.find((record) => record.level === PINO_LEVEL.warn);
    expect(warning).toMatchObject({ msg: 'kafka topics are missing; run make topics', fields: { missing: ['a.v1.dlq'], count: 1 } });
    expect(records.find((record) => record.msg === 'worker ready')?.fields).toMatchObject({ missingTopics: 1 });
    expect(service.isRunning).toBe(true);
    await service.stop();
  });

  it('토픽이 모두 있으면 경고를 남기지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, records } = build({ kafka: { existingTopics: ['a.v1', 'a.v1.dlq'] } });
    await service.start();
    expect(records.some((record) => record.level === PINO_LEVEL.warn)).toBe(false);
    await service.stop();
  });
});

describe('하트비트 (유휴 상태에서도 프로세스를 유지)', () => {
  it('시작하면 ref된 interval이 하나 생기고 주기마다 풀 상태를 로그로 남긴다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, records } = build();

    await service.start();
    expect(vi.getTimerCount()).toBe(1);
    expect(records.filter((record) => record.msg === 'worker heartbeat')).toHaveLength(0);

    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);

    const beats = records.filter((record) => record.msg === 'worker heartbeat');
    expect(beats).toHaveLength(2);
    expect(beats[0]?.fields).toMatchObject({ pool: { total: 0, idle: 0, waiting: 0 } });
    await service.stop();
  });

  it('하트비트 주기는 30초다', () => {
    expect(HEARTBEAT_INTERVAL_MS).toBe(30_000);
  });

  it('종료하면 interval이 해제되고 더는 로그를 남기지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, records } = build();
    await service.start();

    await service.stop();

    expect(vi.getTimerCount()).toBe(0);
    expect(service.isRunning).toBe(false);
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 3);
    expect(records.filter((record) => record.msg === 'worker heartbeat')).toHaveLength(0);
  });
});

describe('WorkerLifecycleService.stop (종료 순서)', () => {
  it('하트비트 해제 -> producer/admin 해제 -> pg 풀 종료 순서로 정리한다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const timersAtDisconnect: number[] = [];
    const { service, events } = build({
      kafka: {
        producerDisconnect: () => {
          timersAtDisconnect.push(vi.getTimerCount());
          return Promise.resolve();
        },
        adminDisconnect: () => {
          timersAtDisconnect.push(vi.getTimerCount());
          return Promise.resolve();
        },
      },
    });
    await service.start();
    events.length = 0;

    await service.stop();

    // Kafka 해제 시점에는 이미 하트비트가 해제돼 있다
    expect(timersAtDisconnect).toEqual([0, 0]);
    expect([...events].sort()).toEqual(['admin.disconnect', 'pool.end', 'producer.disconnect']);
    expect(events.indexOf('pool.end')).toBe(2);
    expect(events.indexOf('producer.disconnect')).toBeLessThan(events.indexOf('pool.end'));
    expect(events.indexOf('admin.disconnect')).toBeLessThan(events.indexOf('pool.end'));
  });

  it('pg 풀은 Kafka 해제가 끝난 뒤에만 닫는다 (해제가 지연돼도 순서 유지)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let releaseProducer: () => void = () => undefined;
    const { service, events } = build({
      kafka: {
        producerDisconnect: () =>
          new Promise<void>((resolve) => {
            releaseProducer = resolve;
          }),
      },
    });
    await service.start();
    events.length = 0;

    const stopping = service.stop();
    await Promise.resolve();
    await Promise.resolve();
    expect(events).not.toContain('pool.end');

    releaseProducer();
    await stopping;
    expect(events.at(-1)).toBe('pool.end');
  });

  it('여러 번 호출해도 한 번만 정리하고 같은 promise를 돌려준다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, events } = build();
    await service.start();
    events.length = 0;

    const first = service.stop();
    const second = service.stop();
    await Promise.all([first, second]);
    await service.stop();

    expect(first).toBe(second);
    expect(events.filter((event) => event === 'pool.end')).toHaveLength(1);
    expect(events.filter((event) => event === 'producer.disconnect')).toHaveLength(1);
  });

  it('start 이전에 stop해도 pg 풀만 안전하게 닫는다', async () => {
    const { service, events } = build();

    await service.stop();

    expect(events).toEqual(['pool.end']);
  });

  it('Kafka 해제가 실패해도 경고만 남기고 pg 풀 종료까지 진행한다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, events, records } = build({
      kafka: { producerDisconnect: () => Promise.reject(new Error('broker gone')) },
    });
    await service.start();
    events.length = 0;

    await expect(service.stop()).resolves.toBeUndefined();

    expect(events).toContain('pool.end');
    expect(events).toContain('admin.disconnect');
    expect(records.find((record) => record.msg === 'worker shutdown step failed')).toMatchObject({
      level: PINO_LEVEL.warn,
      fields: { step: 'kafka producer' },
    });
    expect(records.some((record) => record.msg === 'worker stopped')).toBe(true);
  });

  it('해제가 멈춰도 3초 후 포기하고 나머지 정리를 계속한다 (종료가 10초를 넘기지 않게)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, events, records } = build({
      kafka: { producerDisconnect: () => new Promise<void>(() => undefined) },
    });
    await service.start();
    events.length = 0;
    const started = performance.now();

    await service.stop();

    expect(performance.now() - started).toBeLessThan(5_000);
    expect(events).toContain('pool.end');
    expect(records.find((record) => record.msg === 'worker shutdown step failed')).toMatchObject({
      fields: { step: 'kafka producer' },
    });
  });

  it('종료 완료를 로그로 남긴다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, records } = build();
    await service.start();
    await service.stop();
    expect(records.at(-1)).toMatchObject({ level: PINO_LEVEL.info, msg: 'worker stopped' });
  });
});

describe('WorkerLifecycleService.stop 옵션 (stepTimeoutMs)', () => {
  const hang = (): Promise<void> => new Promise<void>(() => undefined);

  it('기본 단계 제한 시간은 3초이고 부팅 실패 정리용은 1초다', () => {
    expect(SHUTDOWN_STEP_TIMEOUT_MS).toBe(3_000);
    expect(BOOT_FAILURE_CLEANUP_STEP_TIMEOUT_MS).toBe(1_000);
  });

  it('stepTimeoutMs를 주면 단계별로 그 시간 후 포기하고 나머지 정리를 계속한다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, events, records } = build({ kafka: { producerDisconnect: hang, adminDisconnect: hang } });
    await service.start();
    events.length = 0;
    const started = performance.now();

    await service.stop({ stepTimeoutMs: 150 });

    const elapsed = performance.now() - started;
    // 기본값(3초)이 아니라 150ms가 적용됐다
    expect(elapsed).toBeGreaterThanOrEqual(120);
    expect(elapsed).toBeLessThan(1_500);
    expect(events).toContain('pool.end');
    const failures = records.filter((record) => record.msg === 'worker shutdown step failed');
    expect(failures.map((record) => record.fields['step']).sort()).toEqual(['kafka admin', 'kafka producer']);
    expect(String(failures[0]?.fields['error'])).toContain('timed out after 150ms');
    expect(records.some((record) => record.msg === 'worker stopped')).toBe(true);
  });

  it('부팅 실패 정리용 제한 시간(1초)으로 멈춘 연결을 정리하고 약 1초 안에 끝난다', async () => {
    const { service, events } = build({
      kafka: { adminConnect: () => Promise.reject(new Error('unreachable')), producerDisconnect: hang, adminDisconnect: hang },
    });
    await catchError(() => service.start());
    events.length = 0;
    const started = performance.now();

    await service.stop({ stepTimeoutMs: BOOT_FAILURE_CLEANUP_STEP_TIMEOUT_MS });

    const elapsed = performance.now() - started;
    expect(elapsed).toBeGreaterThanOrEqual(900);
    expect(elapsed).toBeLessThan(2_500);
    expect(events).toContain('pool.end');
  });

  it('먼저 호출한 stop의 옵션이 적용되고 이후 호출의 옵션은 무시된다 (짧은 값이 먼저)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service } = build({ kafka: { producerDisconnect: hang } });
    await service.start();
    const started = performance.now();

    const first = service.stop({ stepTimeoutMs: 150 });
    const second = service.stop({ stepTimeoutMs: 60_000 });
    await Promise.all([first, second]);

    expect(first).toBe(second);
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  it('먼저 호출한 stop의 옵션이 적용되고 이후 호출의 옵션은 무시된다 (긴 값이 먼저)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service } = build({ kafka: { producerDisconnect: hang } });
    await service.start();
    const started = performance.now();

    const first = service.stop({ stepTimeoutMs: 600 });
    const second = service.stop({ stepTimeoutMs: 20 });
    await Promise.all([first, second]);

    // 나중 호출의 20ms가 아니라 먼저 호출한 600ms를 기다린다
    expect(performance.now() - started).toBeGreaterThanOrEqual(500);
  });

  it('옵션 없이 먼저 호출하면 이후 호출의 옵션으로 바뀌지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, events } = build();
    await service.start();
    events.length = 0;

    await service.stop();
    await service.stop({ stepTimeoutMs: 1 });

    expect(events.filter((event) => event === 'pool.end')).toHaveLength(1);
  });
});

describe('부팅 실패', () => {
  it('Postgres 점검이 실패하면 WorkerBootError(step=postgres)이며 Kafka는 건드리지 않는다', async () => {
    const { service, events } = build({ queryError: new Error('connect ECONNREFUSED 127.0.0.1:15432') });

    const error = await catchError(() => service.start());

    expect(error).toBeInstanceOf(WorkerBootError);
    expect(error).toMatchObject({ name: 'WorkerBootError', step: 'postgres' });
    expect(events).toEqual(['pg.query']);
    expect(service.isRunning).toBe(false);
  });

  it('오류 사유의 연결 문자열(자격 증명 포함)은 가려진다', async () => {
    const { service } = build({ queryError: new Error('failed for postgres://example_user:example-leaked-password@192.0.2.3:5432/lcc') });

    const error = await catchError(() => service.start());

    expect(error).toBeInstanceOf(WorkerBootError);
    if (error instanceof WorkerBootError) {
      expect(error.reason).toContain('<url>');
      expect(error.message).not.toContain('example-leaked-password');
      expect(error.message).not.toContain('192.0.2.3');
    }
  });

  it('producer 연결 실패는 step=kafka producer로 보고한다', async () => {
    const { service, events } = build({ kafka: { producerConnect: () => Promise.reject(new Error('Local: Broker transport failure')) } });

    const error = await catchError(() => service.start());

    expect(error).toMatchObject({ step: 'kafka producer' });
    expect(events).toEqual(['pg.query', 'producer.connect']);
  });

  it('admin 연결 실패는 step=kafka admin, 토픽 조회 실패는 step=kafka topics다', async () => {
    const adminFailure = build({ kafka: { adminConnect: () => Promise.reject(new Error('nope')) } });
    expect(await catchError(() => adminFailure.service.start())).toMatchObject({ step: 'kafka admin' });

    const listFailure = build({ kafka: { listTopics: () => Promise.reject(new Error('metadata timeout')) } });
    expect(await catchError(() => listFailure.service.start())).toMatchObject({ step: 'kafka topics' });
  });

  it('실패한 뒤 stop하면 이미 만든 연결을 정리하고 하트비트는 남지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { service, events } = build({ kafka: { adminConnect: () => Promise.reject(new Error('nope')) } });
    await catchError(() => service.start());
    events.length = 0;

    await service.stop();

    expect(vi.getTimerCount()).toBe(0);
    expect([...events].sort()).toEqual(['admin.disconnect', 'pool.end', 'producer.disconnect']);
  });
});

describe('부팅 도중 stop() (시그널)', () => {
  it('postgres 단계 중 stop하면 producer를 만들지 않고 하트비트도 시작하지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const gate = deferred();
    const { service, events, records, created } = build({ queryGate: () => gate.promise });

    const starting = service.start();
    await Promise.resolve();
    expect(events).toEqual(['pg.query']);
    const stopping = service.stop();
    gate.resolve();
    await starting;
    await stopping;

    expect(created).toEqual({ producers: 0, admins: 0 });
    expect(events).not.toContain('producer.connect');
    expect(events).not.toContain('admin.connect');
    expect(service.isRunning).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(events).toContain('pool.end');
    expect(records.some((record) => record.msg === 'worker start aborted by shutdown')).toBe(true);
    expect(records.some((record) => record.msg === 'worker ready')).toBe(false);
  });

  it('producer 연결 단계 중 stop하면 연결된 producer만 해제하고 admin은 만들지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const gate = deferred();
    const { service, events, created } = build({ kafka: { producerConnect: () => gate.promise } });

    const starting = service.start();
    // postgres 점검이 끝나 producer 연결 대기에 들어갈 때까지 마이크로태스크를 비운다
    await vi.waitFor(() => {
      expect(events).toContain('producer.connect');
    });
    const stopping = service.stop();
    gate.resolve();
    await starting;
    await stopping;

    expect(created).toEqual({ producers: 1, admins: 0 });
    expect(events).not.toContain('admin.connect');
    expect(events).toContain('producer.disconnect');
    expect(events).not.toContain('admin.disconnect');
    expect(events.at(-1)).toBe('pool.end');
    expect(service.isRunning).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('admin 연결 단계 중 stop하면 토픽 조회와 하트비트 없이 모든 자원을 해제한다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const gate = deferred();
    const { service, events, records } = build({ kafka: { adminConnect: () => gate.promise } });

    const starting = service.start();
    await vi.waitFor(() => {
      expect(events).toContain('admin.connect');
    });
    const stopping = service.stop();
    gate.resolve();
    await starting;
    await stopping;

    expect(events).not.toContain('admin.listTopics');
    expect([...events].sort()).toEqual(['admin.connect', 'admin.disconnect', 'pg.query', 'pool.end', 'producer.connect', 'producer.disconnect']);
    expect(service.isRunning).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(records.some((record) => record.msg === 'worker ready')).toBe(false);
  });

  it('토픽 조회 단계 중 stop하면 하트비트를 시작하지 않고 누락 토픽 경고도 남기지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const gate = deferred();
    const { service, events, records } = build({
      kafka: { listTopics: () => gate.promise.then(() => []) },
    });

    const starting = service.start();
    await vi.waitFor(() => {
      expect(events).toContain('admin.listTopics');
    });
    const stopping = service.stop();
    gate.resolve();
    await starting;
    await stopping;

    expect(service.isRunning).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(records.some((record) => record.msg === 'kafka topics are missing; run make topics')).toBe(false);
    expect(records.some((record) => record.msg === 'worker ready')).toBe(false);
  });

  it('stop 이후 postgres 점검이 실패하면 start는 WorkerBootError로 끝난다 (main이 종료 중이면 무시)', async () => {
    const gate = deferred();
    const { service, created } = build({ queryGate: () => gate.promise });

    const starting = service.start();
    const outcome = catchError(() => starting);
    await Promise.resolve();
    const stopping = service.stop();
    gate.reject(new Error('connection terminated'));

    expect(await outcome).toMatchObject({ name: 'WorkerBootError', step: 'postgres' });
    await stopping;
    expect(created).toEqual({ producers: 0, admins: 0 });
    expect(service.isRunning).toBe(false);
  });
});
