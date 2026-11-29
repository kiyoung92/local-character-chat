import { EventEmitter } from 'node:events';

import type pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDbClient } from '../src/index.js';
import type { DbClient, DbClientOptions } from '../src/index.js';

// createDbClient 단위 테스트: DB에 연결하지 않고 풀 설정과 이벤트 배선만 확인한다 (Pool은 첫 쿼리 전까지 연결하지 않는다)

const URL = 'postgres://example_user:example-secret-password@127.0.0.1:1/unit_test';

const clients: DbClient[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

function open(options: DbClientOptions = {}): DbClient {
  const client = createDbClient(URL, options);
  clients.push(client);
  return client;
}

// pg.Pool이 생성 시 보관하는 옵션
function poolOptions(client: DbClient): pg.PoolOptions {
  return client.pool.options;
}

describe('createDbClient: 제한 시간 시작 파라미터 (DB-2)', () => {
  it('기본값은 pg의 전용 설정(30000/60000)으로 보내고 options(-c)는 보내지 않는다', () => {
    const options = poolOptions(open());

    expect(options.statement_timeout).toBe(30_000);
    expect(options.idle_in_transaction_session_timeout).toBe(60_000);
    expect(options.options).toBeUndefined();
  });

  it('양수 값은 전용 설정으로만 보낸다', () => {
    const options = poolOptions(open({ statementTimeoutMs: 5_000, idleInTransactionSessionTimeoutMs: 120_000 }));

    expect(options.statement_timeout).toBe(5_000);
    expect(options.idle_in_transaction_session_timeout).toBe(120_000);
    expect(options.options).toBeUndefined();
  });

  it('둘 다 0이면 options에 명시적 0을 보내고 전용 설정은 보내지 않는다', () => {
    const options = poolOptions(open({ statementTimeoutMs: 0, idleInTransactionSessionTimeoutMs: 0 }));

    expect(options.options).toBe('-c statement_timeout=0 -c idle_in_transaction_session_timeout=0');
    expect(options.statement_timeout).toBeUndefined();
    expect(options.idle_in_transaction_session_timeout).toBeUndefined();
  });

  it('statementTimeoutMs만 0이면 그 항목만 options로 보내고 다른 항목은 전용 설정을 쓴다', () => {
    const options = poolOptions(open({ statementTimeoutMs: 0 }));

    expect(options.options).toBe('-c statement_timeout=0');
    expect(options.statement_timeout).toBeUndefined();
    expect(options.idle_in_transaction_session_timeout).toBe(60_000);
  });

  it('idleInTransactionSessionTimeoutMs만 0이면 그 항목만 options로 보낸다', () => {
    const options = poolOptions(open({ idleInTransactionSessionTimeoutMs: 0 }));

    expect(options.options).toBe('-c idle_in_transaction_session_timeout=0');
    expect(options.statement_timeout).toBe(30_000);
    expect(options.idle_in_transaction_session_timeout).toBeUndefined();
  });

  it.each([
    ['음수', -1],
    ['음의 큰 수', -30_000],
    ['소수', 1.5],
    ['0.1', 0.1],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['안전한 정수 범위 밖', Number.MAX_SAFE_INTEGER + 1],
  ])('statementTimeoutMs가 %s이면 RangeError를 던진다', (_name, value) => {
    expect(() => createDbClient(URL, { statementTimeoutMs: value })).toThrow(RangeError);
    expect(() => createDbClient(URL, { statementTimeoutMs: value })).toThrow(/statementTimeoutMs must be a non-negative integer/);
  });

  it.each([
    ['음수', -1],
    ['소수', 2.5],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('idleInTransactionSessionTimeoutMs가 %s이면 RangeError를 던진다', (_name, value) => {
    expect(() => createDbClient(URL, { idleInTransactionSessionTimeoutMs: value })).toThrow(RangeError);
    expect(() => createDbClient(URL, { idleInTransactionSessionTimeoutMs: value })).toThrow(
      /idleInTransactionSessionTimeoutMs must be a non-negative integer/,
    );
  });
});

describe('createDbClient: 연결 오류 처리 (DB-1)', () => {
  // pg-pool이 'connect'로 알려 주는 새 클라이언트를 흉내 낸다
  function connectFake(client: DbClient): EventEmitter {
    const fake = new EventEmitter();
    client.pool.emit('connect', fake);
    return fake;
  }

  it('풀에 연결되는 모든 클라이언트에 error 리스너를 단다', () => {
    const client = open({ onPoolError: vi.fn() });

    const first = connectFake(client);
    const second = connectFake(client);

    expect(first.listenerCount('error')).toBe(1);
    expect(second.listenerCount('error')).toBe(1);
  });

  it('클라이언트 오류는 처리기로 전달되고 프로세스를 죽이는 처리되지 않은 error 이벤트가 되지 않는다', () => {
    const handler = vi.fn();
    const fake = connectFake(open({ onPoolError: handler }));
    const error = new Error('terminating connection due to idle-in-transaction timeout');

    expect(() => fake.emit('error', error)).not.toThrow();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(error);
  });

  it('풀과 클라이언트 리스너 양쪽에 오는 같은 오류 객체는 처리기를 한 번만 호출한다', () => {
    const handler = vi.fn();
    const client = open({ onPoolError: handler });
    const fake = connectFake(client);
    const error = new Error('terminating connection due to administrator command');

    // pg-pool은 유휴 클라이언트의 오류를 풀의 'error'로도 다시 내보낸다
    fake.emit('error', error);
    client.pool.emit('error', error, fake);
    // 순서가 반대여도 마찬가지다
    const other = new Error('another');
    client.pool.emit('error', other, fake);
    fake.emit('error', other);

    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenNthCalledWith(1, error);
    expect(handler).toHaveBeenNthCalledWith(2, other);
  });

  it('서로 다른 오류 객체는 메시지가 같아도 각각 전달한다', () => {
    const handler = vi.fn();
    const client = open({ onPoolError: handler });
    const fake = connectFake(client);

    fake.emit('error', new Error('boom'));
    fake.emit('error', new Error('boom'));

    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('여러 클라이언트의 오류는 각각 한 번씩 전달된다', () => {
    const handler = vi.fn();
    const client = open({ onPoolError: handler });
    const first = connectFake(client);
    const second = connectFake(client);
    const firstError = new Error('first');
    const secondError = new Error('second');

    first.emit('error', firstError);
    second.emit('error', secondError);

    expect(handler.mock.calls.map((call: unknown[]) => call[0])).toEqual([firstError, secondError]);
  });

  it('onPoolError를 주지 않으면 연결 문자열 없이 메시지만 stderr에 JSON 한 줄로 남긴다', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const client = open();
    const fake = connectFake(client);
    const error = new Error('terminating connection due to idle-in-transaction timeout');

    fake.emit('error', error);
    client.pool.emit('error', error, fake);

    expect(write).toHaveBeenCalledTimes(1);
    const line = String(write.mock.calls[0]?.[0]);
    expect(line.endsWith('\n')).toBe(true);
    expect(JSON.parse(line)).toEqual({ level: 'error', msg: 'postgres pool error', error: error.message });
    expect(line).not.toContain('example-secret-password');
  });

  it('close는 여러 번 호출해도 같은 Promise를 돌려준다', async () => {
    const client = open();

    const first = client.close();
    const second = client.close();

    expect(second).toBe(first);
    await first;
  });
});
