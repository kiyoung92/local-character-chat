import { TEST_POSTGRES_USER } from '@lcc/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
  DEFAULT_STATEMENT_TIMEOUT_MS,
  createDbClient,
} from '../../src/index.js';
import type { DbClient, DbClientOptions } from '../../src/index.js';
import { startEmptyDatabase } from './support.js';
import type { TestDatabase } from './support.js';

// createDbClient의 서버 측 제한 시간: statement_timeout, idle_in_transaction_session_timeout

let database: TestDatabase;
const clients: DbClient[] = [];

beforeAll(async () => {
  database = await startEmptyDatabase();
});

afterAll(async () => {
  await database.stop();
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

function open(options: DbClientOptions = {}): DbClient {
  const client = createDbClient(database.postgres.url, { max: 2, applicationName: 'lcc-client-test', ...options });
  clients.push(client);
  return client;
}

async function show(client: DbClient, setting: string): Promise<string> {
  // setting은 이 파일의 고정 식별자만 넘긴다
  const result = await client.pool.query<Record<string, string>>(`SHOW ${setting}`);
  return Object.values(result.rows[0] ?? {})[0] ?? '';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// 조건이 참이 될 때까지 짧게 폴링한다 (서버 측 타이머/종료 알림의 도착 시점이 환경마다 다르다)
async function waitUntil(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!condition() && performance.now() < deadline) {
    await sleep(25);
  }
}

describe('기본값', () => {
  it('상수는 30초와 1분이다', () => {
    expect(DEFAULT_STATEMENT_TIMEOUT_MS).toBe(30_000);
    expect(DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS).toBe(60_000);
  });

  it('옵션을 주지 않으면 statement_timeout은 30s, idle_in_transaction_session_timeout은 1min이다', async () => {
    const client = open();

    expect(await show(client, 'statement_timeout')).toBe('30s');
    expect(await show(client, 'idle_in_transaction_session_timeout')).toBe('1min');
  });

  it('풀의 모든 연결에 적용된다', async () => {
    const client = open({ max: 3 });
    const connections = await Promise.all([client.pool.connect(), client.pool.connect(), client.pool.connect()]);
    try {
      for (const connection of connections) {
        const result = await connection.query<{ statement_timeout: string; idle_in_transaction_session_timeout: string }>(
          'SELECT current_setting($1) AS statement_timeout, current_setting($2) AS idle_in_transaction_session_timeout',
          ['statement_timeout', 'idle_in_transaction_session_timeout'],
        );
        expect(result.rows[0]).toEqual({ statement_timeout: '30s', idle_in_transaction_session_timeout: '1min' });
      }
    } finally {
      for (const connection of connections) {
        connection.release();
      }
    }
  });
});

describe('재정의', () => {
  it('statementTimeoutMs와 idleInTransactionSessionTimeoutMs로 값을 바꾼다', async () => {
    const client = open({ statementTimeoutMs: 5_000, idleInTransactionSessionTimeoutMs: 120_000 });

    expect(await show(client, 'statement_timeout')).toBe('5s');
    expect(await show(client, 'idle_in_transaction_session_timeout')).toBe('2min');
  });

  it('하나만 바꿔도 다른 하나는 기본값을 유지한다', async () => {
    const onlyStatement = open({ statementTimeoutMs: 1_500 });
    const onlyIdle = open({ idleInTransactionSessionTimeoutMs: 9_000 });

    expect(await show(onlyStatement, 'statement_timeout')).toBe('1500ms');
    expect(await show(onlyStatement, 'idle_in_transaction_session_timeout')).toBe('1min');
    expect(await show(onlyIdle, 'statement_timeout')).toBe('30s');
    expect(await show(onlyIdle, 'idle_in_transaction_session_timeout')).toBe('9s');
  });
});

describe('0은 명시적으로 무제한(0)을 보낸다 (DB-2)', () => {
  it('0/0이면 서버 기본값과 관계없이 SHOW가 0을 돌려준다', async () => {
    const client = open({ statementTimeoutMs: 0, idleInTransactionSessionTimeoutMs: 0 });

    expect(await show(client, 'statement_timeout')).toBe('0');
    expect(await show(client, 'idle_in_transaction_session_timeout')).toBe('0');
  });

  it('0/0은 options 시작 파라미터로 명시적 0을 보낸다', () => {
    const client = open({ statementTimeoutMs: 0, idleInTransactionSessionTimeoutMs: 0 });

    expect(client.pool.options.options).toBe('-c statement_timeout=0 -c idle_in_transaction_session_timeout=0');
  });

  it('데이터베이스 수준 설정이 있어도 0이면 0으로 덮어쓰고, 기본 옵션은 30s/1min으로 덮어쓴다', async () => {
    await database.client.pool.query("ALTER DATABASE lcc_test SET statement_timeout = '42s'");
    await database.client.pool.query("ALTER DATABASE lcc_test SET idle_in_transaction_session_timeout = '3min'");
    try {
      const unlimited = open({ statementTimeoutMs: 0, idleInTransactionSessionTimeoutMs: 0 });
      const withDefaults = open();

      expect(await show(unlimited, 'statement_timeout')).toBe('0');
      expect(await show(unlimited, 'idle_in_transaction_session_timeout')).toBe('0');
      expect(await show(withDefaults, 'statement_timeout')).toBe('30s');
      expect(await show(withDefaults, 'idle_in_transaction_session_timeout')).toBe('1min');
    } finally {
      await database.client.pool.query('ALTER DATABASE lcc_test RESET statement_timeout');
      await database.client.pool.query('ALTER DATABASE lcc_test RESET idle_in_transaction_session_timeout');
    }
  });

  it('역할 수준 설정이 있어도 0이면 0으로 덮어쓴다', async () => {
    await database.client.pool.query(`ALTER ROLE ${TEST_POSTGRES_USER} SET statement_timeout = '42s'`);
    await database.client.pool.query(`ALTER ROLE ${TEST_POSTGRES_USER} SET idle_in_transaction_session_timeout = '3min'`);
    try {
      const unlimited = open({ statementTimeoutMs: 0, idleInTransactionSessionTimeoutMs: 0 });
      const withDefaults = open();

      expect(await show(unlimited, 'statement_timeout')).toBe('0');
      expect(await show(unlimited, 'idle_in_transaction_session_timeout')).toBe('0');
      expect(await show(withDefaults, 'statement_timeout')).toBe('30s');
      expect(await show(withDefaults, 'idle_in_transaction_session_timeout')).toBe('1min');
    } finally {
      await database.client.pool.query(`ALTER ROLE ${TEST_POSTGRES_USER} RESET statement_timeout`);
      await database.client.pool.query(`ALTER ROLE ${TEST_POSTGRES_USER} RESET idle_in_transaction_session_timeout`);
    }
  });

  it('하나만 0이면 그 설정만 데이터베이스 수준 값을 덮어쓰고 다른 하나는 옵션 값을 쓴다', async () => {
    await database.client.pool.query("ALTER DATABASE lcc_test SET statement_timeout = '42s'");
    await database.client.pool.query("ALTER DATABASE lcc_test SET idle_in_transaction_session_timeout = '3min'");
    try {
      const onlyStatement = open({ statementTimeoutMs: 0, idleInTransactionSessionTimeoutMs: 7_000 });
      const onlyIdle = open({ statementTimeoutMs: 8_000, idleInTransactionSessionTimeoutMs: 0 });

      expect(await show(onlyStatement, 'statement_timeout')).toBe('0');
      expect(await show(onlyStatement, 'idle_in_transaction_session_timeout')).toBe('7s');
      expect(await show(onlyIdle, 'statement_timeout')).toBe('8s');
      expect(await show(onlyIdle, 'idle_in_transaction_session_timeout')).toBe('0');
    } finally {
      await database.client.pool.query('ALTER DATABASE lcc_test RESET statement_timeout');
      await database.client.pool.query('ALTER DATABASE lcc_test RESET idle_in_transaction_session_timeout');
    }
  });

  it('0이면 statement_timeout 없이 제한 시간보다 오래 걸리는 문장도 취소되지 않는다', async () => {
    await database.client.pool.query("ALTER DATABASE lcc_test SET statement_timeout = '200ms'");
    try {
      const unlimited = open({ statementTimeoutMs: 0 });

      const result = await unlimited.pool.query<{ ok: number }>('SELECT 1 AS ok FROM pg_sleep(0.6)');

      expect(result.rows).toEqual([{ ok: 1 }]);
    } finally {
      await database.client.pool.query('ALTER DATABASE lcc_test RESET statement_timeout');
    }
  });
});

describe('잘못된 제한 시간은 RangeError (DB-2)', () => {
  it.each([
    ['음수', -1],
    ['소수', 1.5],
    ['NaN', Number.NaN],
  ])('statementTimeoutMs가 %s이면 createDbClient가 던진다', (_name, value) => {
    expect(() => createDbClient(database.postgres.url, { statementTimeoutMs: value })).toThrow(RangeError);
  });

  it.each([
    ['음수', -1],
    ['소수', 1.5],
    ['NaN', Number.NaN],
  ])('idleInTransactionSessionTimeoutMs가 %s이면 createDbClient가 던진다', (_name, value) => {
    expect(() => createDbClient(database.postgres.url, { idleInTransactionSessionTimeoutMs: value })).toThrow(RangeError);
  });
});

describe('실제 동작', () => {
  it('statement_timeout을 넘기는 문장은 57014(query_canceled)로 취소된다', async () => {
    const client = open({ statementTimeoutMs: 300 });
    const started = performance.now();

    const error: unknown = await client.pool.query('SELECT pg_sleep(10)').then(
      () => undefined,
      (reason: unknown) => reason,
    );

    expect(error).toMatchObject({ code: '57014' });
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it('제한 안에 끝나는 문장은 영향을 받지 않는다', async () => {
    const client = open({ statementTimeoutMs: 2_000 });

    const result = await client.pool.query<{ ok: number }>('SELECT 1 AS ok');

    expect(result.rows).toEqual([{ ok: 1 }]);
  });

  it('트랜잭션을 연 채 방치해 서버가 연결을 끊어도 프로세스는 죽지 않고 onPoolError로 전달된다 (25P03, DB-1)', async () => {
    const errors: Error[] = [];
    const client = open({
      idleInTransactionSessionTimeoutMs: 500,
      max: 1,
      onPoolError: (error) => {
        errors.push(error);
      },
    });
    // 대여한 클라이언트에 테스트가 'error' 리스너를 달지 않는다: createDbClient가 단 리스너만으로 살아남아야 한다
    const connection = await client.pool.connect();
    let released = false;
    try {
      expect(connection.listenerCount('error')).toBeGreaterThanOrEqual(1);
      await connection.query('BEGIN');

      // 서버 제한 시간(500ms)이 지나 연결이 끊기고 오류가 전달될 때까지 기다린 뒤 후속 오류가 더 오는지 잠시 더 본다
      await waitUntil(() => errors.length > 0);
      await sleep(300);

      // 서버가 보낸 FATAL 25P03 (idle-in-transaction 제한 시간 초과)이 처리기로 전달된다
      const fatal = errors.find((candidate) => candidate.message.includes('terminating connection due to idle-in-transaction timeout'));
      expect(fatal).toMatchObject({ code: '25P03' });
      // pg는 이어서 소켓 종료를 별개의 오류 객체로 한 번 더 알릴 수 있다. 그 밖의 오류는 없어야 한다
      for (const candidate of errors) {
        expect(candidate.message).toMatch(/terminating connection due to idle-in-transaction timeout|Connection terminated unexpectedly/);
      }
      expect(errors.length).toBeLessThanOrEqual(2);
      // 끊긴 연결로의 쿼리는 실패한다
      const queryError: unknown = await connection.query('SELECT 1').then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(queryError).toBeInstanceOf(Error);
      // 끊긴 연결은 풀에 돌려주지 않고 폐기한다
      released = true;
      connection.release(queryError instanceof Error ? queryError : true);
    } finally {
      if (!released) {
        connection.release(true);
      }
    }
    // max가 1이어도 풀은 이후 새 연결로 정상 동작한다
    const result = await client.pool.query<{ ok: number }>('SELECT 1 AS ok');
    expect(result.rows).toEqual([{ ok: 1 }]);
  });

  it('유휴 클라이언트(풀에 반환된 연결)가 서버에 의해 끊겨도 한 번만 전달되고 풀은 복구된다', async () => {
    const errors: Error[] = [];
    const client = open({
      max: 1,
      onPoolError: (error) => {
        errors.push(error);
      },
    });
    const probe = await client.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    const pid = probe.rows[0]?.pid;
    expect(pid).toBeTypeOf('number');

    await database.client.pool.query('SELECT pg_terminate_backend($1)', [pid]);
    await waitUntil(() => errors.length > 0);
    await sleep(300);

    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('terminating connection due to administrator command');
    const result = await client.pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    expect(result.rows[0]?.pid).not.toBe(pid);
  });

  it('idle_in_transaction_session_timeout=0이면 트랜잭션을 오래 열어 둬도 끊기지 않는다', async () => {
    const client = open({ idleInTransactionSessionTimeoutMs: 0 });
    const connection = await client.pool.connect();
    try {
      await connection.query('BEGIN');
      await sleep(600);
      const result = await connection.query<{ ok: number }>('SELECT 1 AS ok');
      expect(result.rows).toEqual([{ ok: 1 }]);
      await connection.query('ROLLBACK');
    } finally {
      connection.release();
    }
  });
});
