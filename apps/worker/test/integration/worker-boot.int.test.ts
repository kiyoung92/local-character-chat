import {
  ManagedProcess,
  distEntry,
  getFreePort,
  hasLogMessage,
  parseJsonLine,
  runNode,
  serverEnv,
  startKafka,
  startPostgres,
} from '@lcc/testing';
import type { KafkaTestContainer, PostgresTestContainer } from '@lcc/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// AC12: worker dist를 실제 프로세스로 띄워 ready 로그, 유휴 유지, SIGTERM/SIGINT 종료, 부팅 실패를 검증한다

let postgres: PostgresTestContainer;
let kafka: KafkaTestContainer;
const processes: ManagedProcess[] = [];

beforeAll(async () => {
  [postgres, kafka] = await Promise.all([startPostgres(), startKafka()]);
});

afterAll(async () => {
  await Promise.all([postgres.container.stop(), kafka.container.stop()]);
});

afterEach(async () => {
  await Promise.all(processes.splice(0).map((managed) => managed.dispose()));
});

function startWorker(overrides: Record<string, string> = {}): ManagedProcess {
  const managed = ManagedProcess.start(
    distEntry('apps/worker/dist/main.js'),
    serverEnv({ DATABASE_URL: postgres.url, KAFKA_BROKERS: kafka.brokers, ...overrides }),
  );
  processes.push(managed);
  return managed;
}

const isReady = (line: string): boolean => hasLogMessage(line, 'worker ready');

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

describe('정상 부팅과 종료', () => {
  it('"worker ready" 로그를 남기고 유휴 상태에서도 종료하지 않는다', async () => {
    const worker = startWorker();

    const line = await worker.waitForLine(isReady, 30_000);
    await sleep(1500);

    expect(parseJsonLine(line)).toMatchObject({ msg: 'worker ready', topics: 28 });
    expect(worker.hasExited).toBe(false);
  });

  it('SIGTERM을 받으면 정리하고 종료 코드 0으로 10초 안에 끝난다', async () => {
    const worker = startWorker();
    await worker.waitForLine(isReady, 30_000);

    worker.kill('SIGTERM');
    const exit = await worker.waitForExit(10_000);

    expect(exit).toMatchObject({ exitCode: 0, signal: null });
    expect(exit.elapsedMs).toBeLessThan(40_000);
    expect(worker.stdoutLines.some((line) => hasLogMessage(line, 'worker shutting down'))).toBe(true);
    expect(worker.stdoutLines.some((line) => hasLogMessage(line, 'worker stopped'))).toBe(true);
  });

  it('SIGINT도 종료 코드 0으로 정리한다', async () => {
    const worker = startWorker();
    await worker.waitForLine(isReady, 30_000);

    worker.kill('SIGINT');
    const exit = await worker.waitForExit(10_000);

    expect(exit).toMatchObject({ exitCode: 0, signal: null });
  });

  it('신호를 보낸 뒤 종료까지 10초 이내다 (시그널 전송 시점부터 측정)', async () => {
    const worker = startWorker();
    await worker.waitForLine(isReady, 30_000);

    const sentAt = performance.now();
    worker.kill('SIGTERM');
    await worker.waitForExit(10_000);

    expect(performance.now() - sentAt).toBeLessThan(10_000);
  });

  it('토픽이 아직 없으면 누락 토픽 경고를 남기지만 부팅은 성공한다', async () => {
    const worker = startWorker();

    await worker.waitForLine(isReady, 30_000);

    const warning = worker.stdoutLines.map(parseJsonLine).find((record) => record?.['msg'] === 'kafka topics are missing; run make topics');
    expect(warning).toMatchObject({ level: 40, count: 28 });
  });

  it('JSON 로그만 stdout에 내보낸다', async () => {
    const worker = startWorker();
    await worker.waitForLine(isReady, 30_000);

    for (const line of worker.stdoutLines) {
      expect(parseJsonLine(line), line).toBeDefined();
    }
  });
});

describe('부팅 실패 (AC12)', () => {
  it('Postgres에 연결할 수 없으면 사유를 로그로 남기고 비정상 종료한다 (약 15초 이내)', async () => {
    const closedPort = await getFreePort();
    const worker = startWorker({ DATABASE_URL: `postgres://example_user:example-db-secret@127.0.0.1:${String(closedPort)}/lcc` });

    const exit = await worker.waitForExit(20_000);

    expect(exit.exitCode).toBe(1);
    expect(exit.elapsedMs).toBeLessThan(15_000);
    const failure = worker.stdoutLines.map(parseJsonLine).find((record) => record?.['msg'] === 'worker failed to start');
    expect(failure).toBeDefined();
    expect(String(failure?.['error'])).toContain('postgres');
    expect(worker.output).not.toContain('example-db-secret');
    expect(worker.stdoutLines.some(isReady)).toBe(false);
  });

  it('Kafka에 연결할 수 없으면 사유를 로그로 남기고 비정상 종료한다 (약 15초 이내)', async () => {
    const closedPort = await getFreePort();
    const worker = startWorker({ KAFKA_BROKERS: `127.0.0.1:${String(closedPort)}` });

    const exit = await worker.waitForExit(25_000);

    expect(exit.exitCode).toBe(1);
    // 부팅 실패 정리 단계 제한(1s)과 강제 종료(1.5s) 덕분에 약 10.8초에 끝난다
    expect(exit.elapsedMs).toBeLessThan(12_500);
    const failure = worker.stdoutLines.map(parseJsonLine).find((record) => record?.['msg'] === 'worker failed to start');
    expect(String(failure?.['error'])).toContain('kafka');
    expect(worker.stdoutLines.some(isReady)).toBe(false);
  });
});

describe('부팅 도중 시그널', () => {
  it('Kafka 연결을 시도하는 도중 SIGTERM을 받으면 "worker failed to start" 없이 종료 코드 0으로 끝난다', async () => {
    const closedPort = await getFreePort();
    const worker = startWorker({ KAFKA_BROKERS: `127.0.0.1:${String(closedPort)}` });
    // producer 연결 시도(librdkafka 로그)가 보이면 lifecycle.start()가 진행 중이고 시그널 핸들러도 등록된 상태다
    await worker.waitForLine((line) => parseJsonLine(line)?.['component'] === 'kafka', 20_000);

    worker.kill('SIGTERM');
    const exit = await worker.waitForExit(15_000);

    expect(exit).toMatchObject({ exitCode: 0, signal: null });
    expect(worker.stdoutLines.some((line) => hasLogMessage(line, 'worker shutting down'))).toBe(true);
    expect(worker.stdoutLines.some((line) => hasLogMessage(line, 'worker stopped'))).toBe(true);
    // 시그널로 종료 중일 때의 부팅 실패는 정리 과정의 부산물이므로 오류로 기록하지 않는다
    expect(worker.stdoutLines.some((line) => hasLogMessage(line, 'worker failed to start'))).toBe(false);
    expect(worker.stdoutLines.some(isReady)).toBe(false);
  });

  it('SIGINT도 부팅 도중에는 같은 방식으로 종료 코드 0이다', async () => {
    const closedPort = await getFreePort();
    const worker = startWorker({ KAFKA_BROKERS: `127.0.0.1:${String(closedPort)}` });
    await worker.waitForLine((line) => parseJsonLine(line)?.['component'] === 'kafka', 20_000);

    worker.kill('SIGINT');
    const exit = await worker.waitForExit(15_000);

    expect(exit).toMatchObject({ exitCode: 0, signal: null });
    expect(worker.stdoutLines.some((line) => hasLogMessage(line, 'worker failed to start'))).toBe(false);
  });
});

describe('환경/설정 검증 (AC13, AC14)', () => {
  const SECRET = 'example-secret-value-never-printed';

  it('잘못된 환경 변수면 어디에도 연결하지 않고 종료 코드 1이며 값은 출력하지 않는다', async () => {
    const result = await runNode(
      distEntry('apps/worker/dist/main.js'),
      serverEnv({ DATABASE_URL: `mysql://example_user:${SECRET}@db.example/app`, LOG_LEVEL: 'loud' }),
      { timeoutMs: 20_000 },
    );

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL');
    expect(result.stderr).toContain('LOG_LEVEL');
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(SECRET);
    expect(result.elapsedMs).toBeLessThan(5_000);
  });

  it('API_PORT=abc 같은 공통 변수 오류도 worker가 거부한다', async () => {
    const result = await runNode(distEntry('apps/worker/dist/main.js'), serverEnv({ DATABASE_URL: postgres.url, API_PORT: 'abc' }), {
      timeoutMs: 20_000,
    });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('API_PORT');
  });
});
