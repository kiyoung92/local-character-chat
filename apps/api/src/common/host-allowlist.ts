import { API_ERROR_CODES } from '@lcc/shared';
import type { ApiError } from '@lcc/shared';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';

// DNS rebinding 방어: Host 헤더가 허용 목록(루프백 host:port)에 없으면 라우팅 전에 421로 거부한다.
// 공격자 도메인이 127.0.0.1로 재해석되어도 브라우저는 원래 도메인을 Host로 보내므로 여기서 걸러진다.

export const MISDIRECTED_REQUEST_STATUS = 421;

export const MISDIRECTED_REQUEST_BODY: ApiError = {
  error: { code: API_ERROR_CODES.MISDIRECTED_REQUEST, message: 'Request host is not allowed' },
};

// 로그에 남길 Host 값은 안전한 문자만 남기고 길이를 제한한다 (로그 주입/과다 기록 방지)
const HOST_LOG_MAX_LENGTH = 64;

export function sanitizeHostForLog(host: string | undefined): string {
  if (host === undefined) {
    return '(missing)';
  }
  const cleaned = host.replace(/[^A-Za-z0-9.:[\]-]/g, '?');
  return cleaned.length > HOST_LOG_MAX_LENGTH ? `${cleaned.slice(0, HOST_LOG_MAX_LENGTH)}...` : cleaned;
}

// 호스트 이름은 대소문자를 구분하지 않으므로 소문자로 비교한다
export function isAllowedHost(host: string | undefined, allowedHosts: ReadonlySet<string>): boolean {
  return host !== undefined && allowedHosts.has(host.trim().toLowerCase());
}

export function registerHostAllowlist(
  fastify: FastifyInstance,
  allowedHosts: readonly string[],
  logger: Logger,
): void {
  const allowed = new Set(allowedHosts.map((host) => host.toLowerCase()));
  fastify.addHook('onRequest', (request, reply, done) => {
    const { host } = request.headers;
    if (isAllowedHost(host, allowed)) {
      done();
      return;
    }
    logger.warn({ host: sanitizeHostForLog(host), method: request.method }, 'rejected request with a disallowed Host header');
    // 응답을 보낸 훅은 done을 호출하지 않는다 (이후 단계와 라우트 핸들러를 건너뛴다)
    void reply
      .code(MISDIRECTED_REQUEST_STATUS)
      .type('application/json; charset=utf-8')
      .send(MISDIRECTED_REQUEST_BODY);
  });
}

// pino-http 요청 직렬화 결과({ headers: { host } ... })의 Host 값을 로그용으로 정리한다.
// 거부된 요청도 "request completed" 로그에 헤더가 남으므로 여기서 함께 가린다.
export function sanitizeRequestLog(serialized: unknown): unknown {
  if (typeof serialized !== 'object' || serialized === null || !('headers' in serialized)) {
    return serialized;
  }
  const { headers } = serialized;
  if (typeof headers !== 'object' || headers === null || !('host' in headers)) {
    return serialized;
  }
  const host = typeof headers.host === 'string' ? headers.host : undefined;
  return { ...serialized, headers: { ...headers, host: sanitizeHostForLog(host) } };
}
