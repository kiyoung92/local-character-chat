import type { LoggerService, NestApplicationOptions } from '@nestjs/common';
import { Controller, Get, HttpStatus, Logger } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ApiExceptionFilter, internalErrorLog } from '../src/common/api-exception.filter.js';
import { ApiHttpException } from '../src/common/api-http.exception.js';

// 로그 위생 (Logs): 5xx 로그에는 SQL 바인딩 파라미터/사용자 입력/오류 메시지가 없고
// errName, pgCode, constraint, 스택 프레임만 남는다.

const USER_INPUT_MARKER = 'example-user-input-marker';
const SQL_MARKER = 'insert into "characters" ("name") values ($1)';

// drizzle-orm의 DrizzleQueryError와 같은 모양: 메시지에 SQL과 파라미터가 들어 있고 cause가 pg 오류다
class DrizzleQueryError extends Error {
  override readonly name = 'DrizzleQueryError';
  readonly query = SQL_MARKER;
  readonly params: readonly unknown[] = [USER_INPUT_MARKER];

  constructor(cause: Error) {
    super(`Failed query: ${SQL_MARKER}\nparams: ${USER_INPUT_MARKER}`, { cause });
  }
}

class PgDatabaseError extends Error {
  override readonly name = 'error';
  readonly code = '23505';
  readonly constraint = 'character_versions_character_version_no_uq';
  readonly detail = `Key (character_id, version_no)=(${USER_INPUT_MARKER}, 2) already exists.`;
}

function pgFailure(): DrizzleQueryError {
  return new DrizzleQueryError(new PgDatabaseError(`duplicate key value violates unique constraint ${USER_INPUT_MARKER}`));
}

describe('internalErrorLog (순수 함수)', () => {
  it('Drizzle 오류는 errName, pgCode, constraint, 스택 프레임만 담는다 (메시지/파라미터/SQL/detail 없음)', () => {
    const log = internalErrorLog(pgFailure());

    expect(log.errName).toBe('DrizzleQueryError');
    expect(log.pgCode).toBe('23505');
    expect(log.constraint).toBe('character_versions_character_version_no_uq');
    expect(Object.keys(log).sort()).toEqual(['constraint', 'errName', 'pgCode', 'stack']);
    const serialized = JSON.stringify(log);
    expect(serialized).not.toContain(USER_INPUT_MARKER);
    expect(serialized).not.toContain(SQL_MARKER);
    expect(serialized).not.toContain('Failed query');
    expect(serialized).not.toContain('params');
  });

  it('스택에서 첫 줄(이름: 메시지)을 빼고 "at ..." 호출 프레임만 남긴다', () => {
    const log = internalErrorLog(pgFailure());

    expect(log.stack).toBeDefined();
    const lines = (log.stack ?? '').split('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(/^\s+at\s/);
    }
  });

  it('pg 코드가 없는 일반 오류는 errName만(+스택) 담고 메시지는 담지 않는다', () => {
    const log = internalErrorLog(new TypeError(`broken ${USER_INPUT_MARKER}`));

    expect(log.errName).toBe('TypeError');
    expect(log).not.toHaveProperty('pgCode');
    expect(log).not.toHaveProperty('constraint');
    expect(JSON.stringify(log)).not.toContain(USER_INPUT_MARKER);
  });

  it('Error가 아닌 값을 던져도 값 자체를 로그에 넣지 않는다 (errName은 typeof)', () => {
    expect(internalErrorLog(`raw string ${USER_INPUT_MARKER}`)).toEqual({ errName: 'string' });
    expect(JSON.stringify(internalErrorLog({ secret: USER_INPUT_MARKER }))).not.toContain(USER_INPUT_MARKER);
    expect(internalErrorLog(undefined)).toEqual({ errName: 'undefined' });
  });

  it('최상위 오류에 code/constraint가 있어도 읽는다 (cause 없는 pg 오류)', () => {
    const log = internalErrorLog(new PgDatabaseError(USER_INPUT_MARKER));

    expect(log).toMatchObject({ errName: 'error', pgCode: '23505', constraint: 'character_versions_character_version_no_uq' });
    expect(JSON.stringify(log)).not.toContain(USER_INPUT_MARKER);
  });
});

// 메시지(또는 SQL 바인딩 파라미터)에 사용자 입력이 여러 줄로 들어오고, 그 줄이 V8 호출 프레임처럼 생긴 경우
const FRAME_LIKE_INPUT_LINES = [`    at ${USER_INPUT_MARKER}`, '    at dawn she wakes (example.ts:1:1)', '    at example.ts:2:3'] as const;
const MULTI_LINE_MESSAGE = `Failed query: ${SQL_MARKER}\nparams: first,\n${FRAME_LIKE_INPUT_LINES.join('\n')}\nlast line`;

function expectNoUserInput(serialized: string): void {
  expect(serialized).not.toContain(USER_INPUT_MARKER);
  expect(serialized).not.toContain('dawn she wakes');
  expect(serialized).not.toContain('example.ts');
  expect(serialized).not.toContain('last line');
  expect(serialized).not.toContain(SQL_MARKER);
}

describe('internalErrorLog (스택 머리부 제거)', () => {
  it('프레임처럼 보이는 줄이 든 여러 줄 메시지는 위치로 잘려 로그에 남지 않는다', () => {
    const log = internalErrorLog(new Error(MULTI_LINE_MESSAGE));

    expectNoUserInput(JSON.stringify(log));
    expect(log.stack).toBeDefined();
  });

  it('이름이 있는 오류 머리부(`DrizzleQueryError: ...`)도 위치로 잘린다', () => {
    class NamedQueryError extends Error {
      override readonly name = 'DrizzleQueryError';
    }

    const log = internalErrorLog(new NamedQueryError(MULTI_LINE_MESSAGE));

    expect(log.errName).toBe('DrizzleQueryError');
    expectNoUserInput(JSON.stringify(log));
    expect(log.stack).toContain('api-exception-log.test.ts');
  });

  it('스택을 캡처한 뒤 name이 바뀐 경우(머리부 불일치 fallback)에도 여러 줄 메시지가 남지 않는다', () => {
    const error = new Error(MULTI_LINE_MESSAGE);
    expect((error.stack ?? '').startsWith(`Error: ${MULTI_LINE_MESSAGE}`)).toBe(true);
    error.name = 'RenamedAfterCaptureError';

    const log = internalErrorLog(error);

    expect(log.errName).toBe('RenamedAfterCaptureError');
    expectNoUserInput(JSON.stringify(log));
    // fallback에서도 실제 호출 프레임은 남는다
    expect(log.stack).toContain('api-exception-log.test.ts');
  });

  it('메시지가 바뀐 경우처럼 머리부도 메시지도 스택에서 찾지 못하면 엄격한 프레임 패턴만 적용한다 (입력 줄 중 형식이 어긋난 줄은 걸러진다)', () => {
    const error = new Error('original');
    error.message = `changed after capture\n    at ${USER_INPUT_MARKER}`;

    const log = internalErrorLog(error);

    expect(JSON.stringify(log)).not.toContain(USER_INPUT_MARKER);
    expect(JSON.stringify(log)).not.toContain('changed after capture');
    expect(log.stack).toContain('api-exception-log.test.ts');
  });

  it('실제 호출 프레임은 그대로 남고, 모든 줄이 엄격한 V8 프레임 형식이다', () => {
    const log = internalErrorLog(new Error(MULTI_LINE_MESSAGE));

    const lines = (log.stack ?? '').split('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatch(/^\s+at\s.+(\(.+:\d+:\d+\)|:\d+:\d+)$/);
    }
    expect(lines.some((line) => line.includes('api-exception-log.test.ts'))).toBe(true);
  });

  it('빈 메시지 오류도 머리부(이름)만 제거하고 프레임을 남긴다', () => {
    const log = internalErrorLog(new TypeError(''));

    expect(log.errName).toBe('TypeError');
    expect(log.stack).toContain('api-exception-log.test.ts');
    expect(log.stack).not.toContain('TypeError');
  });

  it('cause의 메시지와 스택은 로그에 넣지 않는다 (cause 안의 프레임 모양 입력 포함)', () => {
    const cause = new Error(MULTI_LINE_MESSAGE);
    const log = internalErrorLog(new Error('outer', { cause }));

    expectNoUserInput(JSON.stringify(log));
    expect(JSON.stringify(log)).not.toContain('outer');
  });

  it('메시지는 어떤 필드에도 들어가지 않는다 (일반 오류)', () => {
    const log = internalErrorLog(new RangeError(MULTI_LINE_MESSAGE));

    expect(Object.keys(log).sort()).toEqual(['errName', 'stack']);
    expectNoUserInput(JSON.stringify(log));
  });
});

@Controller('probe')
class ProbeController {
  @Get('db-failure')
  dbFailure(): never {
    throw pgFailure();
  }

  @Get('plain-failure')
  plainFailure(): never {
    throw new Error(`boom ${USER_INPUT_MARKER}`);
  }

  @Get('shutting-down')
  shuttingDown(): never {
    throw new ApiHttpException(HttpStatus.SERVICE_UNAVAILABLE, 'SERVICE_UNAVAILABLE', '서버가 종료되는 중입니다. 잠시 후 다시 시도하세요.');
  }
}

interface CapturedCall {
  readonly level: 'error' | 'warn' | 'log';
  readonly args: readonly unknown[];
}

describe('ApiExceptionFilter 5xx 로그 (HTTP)', () => {
  const calls: CapturedCall[] = [];
  let app: NestFastifyApplication;

  const capturing: LoggerService = {
    log: (...args: unknown[]) => calls.push({ level: 'log', args }),
    warn: (...args: unknown[]) => calls.push({ level: 'warn', args }),
    error: (...args: unknown[]) => calls.push({ level: 'error', args }),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
      providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
    }).compile();
    const options: Readonly<Pick<NestApplicationOptions, 'logger'>> = { logger: false };
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), options);
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    // test/setup.ts 기본값(로그 끔)으로 되돌린다
    Logger.overrideLogger(false);
    calls.length = 0;
  });

  it('DB 오류로 500이 나면 오류 로그를 한 번 남기고 SQL/파라미터/사용자 입력이 로그에 없다', async () => {
    Logger.overrideLogger(capturing);

    const response = await app.inject({ method: 'GET', url: '/probe/db-failure' });

    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
    const errors = calls.filter((call) => call.level === 'error');
    expect(errors).toHaveLength(1);
    const first = errors[0]?.args[0];
    expect(first).toMatchObject({ errName: 'DrizzleQueryError', pgCode: '23505', constraint: 'character_versions_character_version_no_uq' });
    const everything = JSON.stringify(calls);
    expect(everything).not.toContain(USER_INPUT_MARKER);
    expect(everything).not.toContain(SQL_MARKER);
    expect(everything).not.toContain('Failed query');
    expect(everything).not.toContain('"params"');
    expect(response.body).not.toContain(USER_INPUT_MARKER);
  });

  it('일반 예외도 메시지 없이 errName만 남긴다', async () => {
    Logger.overrideLogger(capturing);

    const response = await app.inject({ method: 'GET', url: '/probe/plain-failure' });

    expect(response.statusCode).toBe(500);
    const errors = calls.filter((call) => call.level === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.args[0]).toMatchObject({ errName: 'Error' });
    expect(JSON.stringify(calls)).not.toContain(USER_INPUT_MARKER);
  });

  it('종료 중 거부(503 SERVICE_UNAVAILABLE)는 의도된 응답이라 오류 로그를 남기지 않는다', async () => {
    Logger.overrideLogger(capturing);

    const response = await app.inject({ method: 'GET', url: '/probe/shutting-down' });

    expect(response.statusCode).toBe(503);
    expect(JSON.parse(response.body)).toEqual({
      error: { code: 'SERVICE_UNAVAILABLE', message: '서버가 종료되는 중입니다. 잠시 후 다시 시도하세요.' },
    });
    expect(calls.filter((call) => call.level === 'error')).toHaveLength(0);
  });

  it('4xx(존재하지 않는 경로)는 오류 로그를 남기지 않는다', async () => {
    Logger.overrideLogger(capturing);

    const response = await app.inject({ method: 'GET', url: '/probe/missing' });

    expect(response.statusCode).toBe(404);
    expect(calls.filter((call) => call.level === 'error')).toHaveLength(0);
  });
});
