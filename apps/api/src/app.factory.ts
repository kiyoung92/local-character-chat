import type { NestApplicationOptions } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Logger } from 'nestjs-pino';

import { AppModule } from './app.module.js';
import { registerHostAllowlist } from './common/host-allowlist.js';
import { registerMutationGuard } from './common/mutation-guard.js';
import type { ApiRuntimeConfig } from './config/env.module.js';

export const API_GLOBAL_PREFIX = 'api';

// 초기화 로그를 pino 로거로 보내기 위해 useLogger 전까지 버퍼링한다.
// CORS는 켜지 않는다 (기본값 off): 웹은 Vite 프록시(동일 출처)로 호출한다.
// NestApplicationOptions는 클래스 타입이라 객체 리터럴을 직접 넘기지 않고 필요한 필드만 고른 타입으로 선언한다.
const APP_OPTIONS: Readonly<Pick<NestApplicationOptions, 'bufferLogs'>> = { bufferLogs: true };

// main과 테스트가 공유하는 앱 생성 함수 (listen은 호출하지 않는다)
export async function createApp(config: ApiRuntimeConfig): Promise<NestFastifyApplication> {
  const app = await NestFactory.create(AppModule.forRoot(config), new FastifyAdapter(), APP_OPTIONS);
  app.useLogger(app.get(Logger));
  // Host 허용 목록 검사는 다른 모든 처리(미들웨어, 라우팅)보다 먼저 실행되도록 init 전에 등록한다
  const fastify = app.getHttpAdapter().getInstance();
  registerHostAllowlist(fastify, config.env.allowedHosts, config.logger);
  // 교차 출처 변경 요청(403)과 JSON이 아닌 본문(415) 거부. Host 검사(421) 다음, 라우팅/본문 파싱 전에 실행된다
  registerMutationGuard(fastify, config.env.allowedHosts, config.logger);
  app.setGlobalPrefix(API_GLOBAL_PREFIX);
  // enableShutdownHooks는 쓰지 않는다: Nest 기본 핸들러는 정리 후 같은 시그널로 자신을 다시 죽여 종료 코드가 143이 된다.
  // SIGTERM/SIGINT 처리는 main.ts가 app.close() 후 종료 코드 0으로 끝낸다 (onApplicationShutdown 훅은 close()에서 실행된다).
  return app;
}
