import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import * as schema from './schema/index.js';

export type DbSchema = typeof schema;
export type Database = NodePgDatabase<DbSchema>;

export interface DbClient {
  readonly pool: pg.Pool;
  readonly db: Database;
  // 풀의 모든 연결을 닫는다 (여러 번 호출해도 안전)
  readonly close: () => Promise<void>;
}

export interface DbClientOptions {
  // 연결 오류(Postgres 재시작, 서버 측 제한 시간 초과로 끊긴 연결 등) 처리기. 지정하지 않으면 stderr에 메시지만 남긴다.
  // 풀의 'error'와 각 클라이언트의 'error'에 모두 연결되며, 같은 오류는 한 번만 전달된다.
  readonly onPoolError?: (error: Error) => void;
  readonly max?: number;
  readonly connectionTimeoutMillis?: number;
  readonly idleTimeoutMillis?: number;
  readonly applicationName?: string;
  // 서버 측 문장 제한 시간 (ms, 기본 30초). 0이면 명시적으로 0(무제한)을 보내 DB/역할 수준 설정도 덮어쓴다.
  readonly statementTimeoutMs?: number;
  // 트랜잭션 안에서 유휴 상태로 머무를 수 있는 시간 (ms, 기본 60초). 0이면 명시적으로 0(무제한)을 보낸다.
  // 열린 트랜잭션이 잠금을 붙잡은 채 버려지는 것을 서버가 끊어 준다 (FATAL 25P03으로 연결 종료).
  readonly idleInTransactionSessionTimeoutMs?: number;
}

// 앱 풀의 서버 측 제한 시간 기본값. 마이그레이션 CLI는 긴 DDL(인덱스 생성 등)을 위해 0으로 끈다.
export const DEFAULT_STATEMENT_TIMEOUT_MS = 30_000;
export const DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS = 60_000;

function defaultPoolErrorHandler(error: Error): void {
  // 연결 문자열/자격 증명이 섞이지 않도록 메시지만 기록한다
  process.stderr.write(`${JSON.stringify({ level: 'error', msg: 'postgres pool error', error: error.message })}\n`);
}

// 제한 시간 값은 시작 파라미터 문자열에 들어가므로 0 이상의 정수만 허용한다
function timeoutMs(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}

export function createDbClient(url: string, options: DbClientOptions = {}): DbClient {
  const statementTimeout = timeoutMs('statementTimeoutMs', options.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS);
  const idleInTransactionTimeout = timeoutMs(
    'idleInTransactionSessionTimeoutMs',
    options.idleInTransactionSessionTimeoutMs ?? DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
  );
  // pg는 statement_timeout 등이 0(falsy)이면 시작 파라미터를 아예 보내지 않아 DB/역할 수준 설정이 그대로 남는다.
  // 그래서 0은 `options`(-c)로 명시적으로 보내고, 양수는 pg의 전용 설정으로 보낸다.
  const explicitZeros: string[] = [];
  if (statementTimeout === 0) {
    explicitZeros.push('-c statement_timeout=0');
  }
  if (idleInTransactionTimeout === 0) {
    explicitZeros.push('-c idle_in_transaction_session_timeout=0');
  }
  const pool = new pg.Pool({
    connectionString: url,
    max: options.max ?? 10,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 2_000,
    idleTimeoutMillis: options.idleTimeoutMillis ?? 30_000,
    application_name: options.applicationName ?? 'lcc',
    ...(statementTimeout > 0 ? { statement_timeout: statementTimeout } : {}),
    ...(idleInTransactionTimeout > 0 ? { idle_in_transaction_session_timeout: idleInTransactionTimeout } : {}),
    ...(explicitZeros.length > 0 ? { options: explicitZeros.join(' ') } : {}),
  });

  // 유휴 클라이언트 오류는 풀의 'error'와 클라이언트 리스너 양쪽에 오므로 같은 오류 객체는 한 번만 넘긴다
  const handler = options.onPoolError ?? defaultPoolErrorHandler;
  const reported = new WeakSet<Error>();
  const report = (error: Error): void => {
    if (reported.has(error)) {
      return;
    }
    reported.add(error);
    handler(error);
  };
  pool.on('error', report);
  // pg-pool은 대여 중인 클라이언트에서 자신의 'error' 리스너를 떼어 낸다. 진행 중인 쿼리 없이
  // 서버가 연결을 끊으면(예: idle_in_transaction_session_timeout) 리스너 없는 'error' 이벤트가
  // 프로세스를 종료시키므로, 모든 클라이언트에 항상 리스너를 달아 둔다.
  // 끊긴 클라이언트는 이후 쿼리가 실패하고 release(err) 시 풀이 폐기한다.
  pool.on('connect', (client) => {
    client.on('error', report);
  });

  const db = drizzle({ client: pool, schema });

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= pool.end();
    return closing;
  };

  return { pool, db, close };
}
