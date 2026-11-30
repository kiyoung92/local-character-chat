import type { NestApplicationOptions } from '@nestjs/common';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  InternalServerErrorException,
  Post,
} from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { ApiErrorSchema } from '@lcc/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ApiExceptionFilter, mapException } from '../src/common/api-exception.filter.js';
import { ApiHttpException } from '../src/common/api-http.exception.js';
import { ZodResponse } from '../src/common/zod-response.decorator.js';
import { ZodResponseInterceptor } from '../src/common/zod-response.interceptor.js';
import { ZodValidationPipe } from '../src/common/zod-validation.pipe.js';

// AC20: 검증 실패는 400 VALIDATION_FAILED, 알 수 없는 예외는 스택 없는 500 INTERNAL

const CreateSchema = z.object({ name: z.string().min(1), count: z.number().int().positive() });
const PublicSchema = z.object({ id: z.string(), count: z.number() });

const SECRET_MARKER = 'example-internal-marker';

@Controller('test')
class TestController {
  @Post('echo')
  echo(@Body(new ZodValidationPipe(CreateSchema)) body: z.output<typeof CreateSchema>): z.output<typeof CreateSchema> {
    return body;
  }

  @Get('boom')
  boom(): never {
    throw new Error(`database exploded: postgres://example_user:${SECRET_MARKER}@db.example:5432/app`);
  }

  @Get('api-exception')
  apiException(): never {
    throw new ApiHttpException(409, 'CONFLICT_CUSTOM', 'custom conflict', [{ path: 'x', message: 'dup' }]);
  }

  @Get('bad-request')
  badRequest(): never {
    throw new BadRequestException('client sent garbage');
  }

  @Get('forbidden')
  forbidden(): never {
    throw new ForbiddenException('nope');
  }

  @Get('http-500')
  http500(): never {
    throw new InternalServerErrorException(`leaky detail ${SECRET_MARKER}`);
  }

  @Get('good-response')
  @ZodResponse(PublicSchema)
  goodResponse(): unknown {
    return { id: 'a', count: 2, passwordHash: SECRET_MARKER };
  }

  @Get('bad-response')
  @ZodResponse(PublicSchema)
  badResponse(): unknown {
    return { id: 'a', count: 'not-a-number' };
  }

  @Get('plain')
  plain(): { readonly ok: true } {
    return { ok: true };
  }
}

// NestApplicationOptions는 클래스 타입이라 필요한 필드만 고른 타입으로 선언한다
const APP_OPTIONS: Readonly<Pick<NestApplicationOptions, 'logger'>> = { logger: false };

let app: NestFastifyApplication;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [TestController],
    providers: [
      { provide: APP_FILTER, useClass: ApiExceptionFilter },
      { provide: APP_INTERCEPTOR, useClass: ZodResponseInterceptor },
    ],
  }).compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), APP_OPTIONS);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
});

afterAll(async () => {
  await app.close();
});

async function request(method: 'GET' | 'POST', url: string, payload?: unknown) {
  const response = await app.inject({ method, url, ...(payload === undefined ? {} : { payload: JSON.stringify(payload), headers: { 'content-type': 'application/json' } }) });
  const body: unknown = response.body === '' ? undefined : JSON.parse(response.body);
  return { status: response.statusCode, body, raw: response.body, contentType: String(response.headers['content-type']) };
}

describe('ZodValidationPipe (HTTP)', () => {
  it('올바른 본문은 201(Nest의 POST 기본값)로 처리된다', async () => {
    const response = await request('POST', '/test/echo', { name: 'Example Name', count: 2 });
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ name: 'Example Name', count: 2 });
  });

  it('검증에 실패하면 400 + {error:{code:VALIDATION_FAILED, details:[{path,...}]}}를 돌려준다', async () => {
    const response = await request('POST', '/test/echo', { name: '', count: 'many' });

    expect(response.status).toBe(400);
    expect(response.contentType).toContain('application/json');
    const parsed = ApiErrorSchema.parse(response.body);
    expect(parsed.error.code).toBe('VALIDATION_FAILED');
    expect(parsed.error.message).toBe('Request validation failed');
    expect((parsed.error.details ?? []).map((detail) => detail.path).sort()).toEqual(['count', 'name']);
  });

  it('본문이 없으면 400 VALIDATION_FAILED다', async () => {
    const response = await app.inject({ method: 'POST', url: '/test/echo' });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body)).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
  });

  it('JSON이 깨진 본문은 400 BAD_REQUEST이며 스택/원문이 없다', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/test/echo',
      payload: '{"name": ',
      headers: { 'content-type': 'application/json' },
    });
    expect(response.statusCode).toBe(400);
    const parsed = ApiErrorSchema.parse(JSON.parse(response.body));
    expect(parsed.error.code).toBe('BAD_REQUEST');
    expect(response.body).not.toContain('"name"');
  });
});

describe('ApiExceptionFilter (HTTP)', () => {
  it('알 수 없는 예외는 500 INTERNAL이며 본문에 스택, 메시지, 연결 문자열이 없다', async () => {
    const response = await request('GET', '/test/boom');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
    expect(response.raw).not.toContain(SECRET_MARKER);
    expect(response.raw).not.toContain('postgres://');
    expect(response.raw).not.toMatch(/\bat\s.+\(.+:\d+:\d+\)/);
    expect(response.raw).not.toContain('stack');
  });

  it('HttpException(4xx)은 상태 코드별 기본 코드와 원래 메시지를 쓴다', async () => {
    expect(await request('GET', '/test/bad-request')).toMatchObject({
      status: 400,
      body: { error: { code: 'BAD_REQUEST', message: 'client sent garbage' } },
    });
    expect(await request('GET', '/test/forbidden')).toMatchObject({
      status: 403,
      body: { error: { code: 'FORBIDDEN', message: 'nope' } },
    });
  });

  it('HttpException(5xx)의 메시지는 숨기고 INTERNAL로 응답한다', async () => {
    const response = await request('GET', '/test/http-500');
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: { code: 'INTERNAL', message: 'Internal server error' } });
    expect(response.raw).not.toContain(SECRET_MARKER);
  });

  it('ApiHttpException은 코드, 메시지, details를 그대로 내보낸다', async () => {
    const response = await request('GET', '/test/api-exception');
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: { code: 'CONFLICT_CUSTOM', message: 'custom conflict', details: [{ path: 'x', message: 'dup' }] },
    });
  });

  it('존재하지 않는 경로는 404 NOT_FOUND 형식의 ApiError다', async () => {
    const response = await request('GET', '/test/does-not-exist');
    expect(response.status).toBe(404);
    expect(ApiErrorSchema.safeParse(response.body).success).toBe(true);
    expect(response.body).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('허용되지 않는 메서드도 ApiError 형식이다', async () => {
    const response = await request('POST', '/test/plain', {});
    expect(ApiErrorSchema.safeParse(response.body).success).toBe(true);
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

describe('ZodResponseInterceptor (HTTP)', () => {
  it('스키마에 맞는 응답은 통과시키고 스키마에 없는 키(민감 필드)를 제거한다', async () => {
    const response = await request('GET', '/test/good-response');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: 'a', count: 2 });
    expect(response.raw).not.toContain(SECRET_MARKER);
  });

  it('스키마를 어기는 응답은 500 RESPONSE_VALIDATION_FAILED로 막는다', async () => {
    const response = await request('GET', '/test/bad-response');
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: { code: 'RESPONSE_VALIDATION_FAILED', message: 'Response validation failed' } });
  });

  it('@ZodResponse가 없는 핸들러는 그대로 통과한다', async () => {
    expect(await request('GET', '/test/plain')).toMatchObject({ status: 200, body: { ok: true } });
  });
});

describe('mapException', () => {
  it('Fastify 스타일 4xx 오류(statusCode 속성)를 상태 코드별 코드로 바꾼다', () => {
    expect(mapException(Object.assign(new Error('Payload too large'), { statusCode: 413 }))).toEqual({
      status: 413,
      body: { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Bad request' } },
    });
    expect(mapException(Object.assign(new Error('x'), { statusCode: 418 }))).toEqual({
      status: 418,
      body: { error: { code: 'HTTP_ERROR', message: 'Bad request' } },
    });
  });

  it('statusCode가 5xx이거나 4xx 범위 밖이면 일반 500으로 취급한다', () => {
    expect(mapException(Object.assign(new Error('x'), { statusCode: 502 })).status).toBe(500);
    expect(mapException({ statusCode: 'abc' }).status).toBe(500);
    expect(mapException({ statusCode: 200 }).status).toBe(500);
  });

  it('Error가 아닌 값(문자열, null, undefined, 객체)도 500 INTERNAL이다', () => {
    for (const thrown of ['boom', null, undefined, 42, { message: SECRET_MARKER }]) {
      const mapped = mapException(thrown);
      expect(mapped).toEqual({ status: 500, body: { error: { code: 'INTERNAL', message: 'Internal server error' } } });
    }
  });

  it('상태 코드 표에 있는 4xx를 모두 알려진 코드로 매핑한다', () => {
    const expected: readonly (readonly [number, string])[] = [
      [401, 'UNAUTHORIZED'],
      [404, 'NOT_FOUND'],
      [405, 'METHOD_NOT_ALLOWED'],
      [409, 'CONFLICT'],
      [415, 'UNSUPPORTED_MEDIA_TYPE'],
      [422, 'UNPROCESSABLE_ENTITY'],
      [429, 'TOO_MANY_REQUESTS'],
    ];
    for (const [status, code] of expected) {
      expect(mapException(Object.assign(new Error('x'), { statusCode: status })).body.error.code, String(status)).toBe(code);
    }
  });

  it('HttpException 503은 SERVICE_UNAVAILABLE로 매핑한다 (종료 중 거부)', () => {
    const mapped = mapException(new HttpException('shutting down', 503));

    expect(mapped.status).toBe(503);
    expect(mapped.body.error.code).toBe('SERVICE_UNAVAILABLE');
  });
});
