import { pino } from 'pino';
import type { Logger } from 'pino';

import type { LogLevel } from '../config/env.js';

// api/worker/CLI 공통 루트 pino 로거. 요청 헤더의 인증 정보/쿠키는 항상 가린다.

export const REDACTED_LOG_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
] as const;

export interface RootLoggerOptions {
  readonly name: string;
  readonly level: LogLevel;
  // pino-pretty 트랜스포트의 절대 경로 (개발 모드에서만 지정). 없으면 JSON 한 줄 로그를 stdout에 쓴다.
  readonly prettyTarget?: string;
}

export function createRootLogger(options: RootLoggerOptions): Logger {
  return pino({
    name: options.name,
    level: options.level,
    redact: { paths: [...REDACTED_LOG_PATHS], censor: '[REDACTED]' },
    ...(options.prettyTarget === undefined
      ? {}
      : { transport: { target: options.prettyTarget, options: { colorize: true, singleLine: true } } }),
  });
}
