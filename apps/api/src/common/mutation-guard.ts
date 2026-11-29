import { API_ERROR_CODES } from '@lcc/shared';
import type { ApiError } from '@lcc/shared';
import type { FastifyInstance } from 'fastify';
import type { IncomingHttpHeaders } from 'node:http';
import type { Logger } from 'pino';

// 변경 요청(POST/PUT/PATCH/DELETE 등) CSRF 방어. Host 허용 목록(421) 다음, 라우팅/본문 파싱 전에 실행한다.
// - Origin이 있으면 허용 출처(http:// + ALLOWED_HOSTS 항목)와 정확히 일치해야 한다 (Sec-Fetch-Site는 보지 않는다).
// - Origin이 없으면 Sec-Fetch-Site가 same-origin 또는 none일 때만 통과한다 (헤더 없는 curl도 거부).
// - 본문이 있으면 Content-Type이 application/json이어야 한다 (단순 요청 form/text 본문 차단, 415).
// 경로 접두사 정규화로 우회되지 않도록 모든 경로에 적용한다. 그래서 존재하지 않는 경로의 변경 요청도 404보다 403/415가 먼저다.

export const FORBIDDEN_STATUS = 403;
export const UNSUPPORTED_MEDIA_TYPE_STATUS = 415;

export const FORBIDDEN_BODY: ApiError = {
  error: { code: API_ERROR_CODES.FORBIDDEN, message: 'Cross-site request rejected' },
};

export const UNSUPPORTED_MEDIA_TYPE_BODY: ApiError = {
  error: { code: API_ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, message: 'Content-Type must be application/json' },
};

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);
const ALLOWED_FETCH_SITES: ReadonlySet<string> = new Set(['same-origin', 'none']);
const JSON_MEDIA_TYPE = 'application/json';

export type MutationRejectReason = 'origin_mismatch' | 'cross_site_fetch' | 'unsupported_media_type';

export type MutationDecision =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: number;
      readonly body: ApiError;
      readonly reason: MutationRejectReason;
    };

export interface MutationRequest {
  readonly method: string;
  readonly headers: IncomingHttpHeaders;
}

// 허용 출처 목록. 웹은 Vite 프록시(동일 출처)로 호출하므로 http 스킴만 둔다.
export function buildAllowedOrigins(allowedHosts: readonly string[]): ReadonlySet<string> {
  return new Set(allowedHosts.map((host) => `http://${host}`.toLowerCase()));
}

// 같은 헤더가 여러 번 오면 배열이 될 수 있다. 하나로 합쳐 비교하므로 여러 값은 일치하지 않아 거부된다.
function headerValue(value: string | readonly string[] | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return typeof value === 'string' ? value : value.join(',');
}

function hasBody(headers: IncomingHttpHeaders): boolean {
  if (headers['transfer-encoding'] !== undefined) {
    return true;
  }
  const contentLength = headers['content-length'];
  return contentLength !== undefined && contentLength !== '0';
}

function mediaType(contentType: string | undefined): string | undefined {
  if (contentType === undefined) {
    return undefined;
  }
  return contentType.split(';')[0]?.trim().toLowerCase();
}

function reject(status: number, body: ApiError, reason: MutationRejectReason): MutationDecision {
  return { ok: false, status, body, reason };
}

// 순수 판정 함수 (Fastify 없이 테스트 가능)
export function evaluateMutationRequest(request: MutationRequest, allowedOrigins: ReadonlySet<string>): MutationDecision {
  if (SAFE_METHODS.has(request.method.toUpperCase())) {
    return { ok: true };
  }
  const { headers } = request;
  const origin = headerValue(headers.origin);
  if (origin !== undefined) {
    // 'null', 쉼표로 이은 목록, 다른 포트 등은 모두 정확히 일치하지 않으므로 거부된다
    if (!allowedOrigins.has(origin.trim().toLowerCase())) {
      return reject(FORBIDDEN_STATUS, FORBIDDEN_BODY, 'origin_mismatch');
    }
  } else {
    const fetchSite = headerValue(headers['sec-fetch-site'])?.trim().toLowerCase();
    if (fetchSite === undefined || !ALLOWED_FETCH_SITES.has(fetchSite)) {
      return reject(FORBIDDEN_STATUS, FORBIDDEN_BODY, 'cross_site_fetch');
    }
  }
  if (hasBody(headers) && mediaType(headers['content-type']) !== JSON_MEDIA_TYPE) {
    return reject(UNSUPPORTED_MEDIA_TYPE_STATUS, UNSUPPORTED_MEDIA_TYPE_BODY, 'unsupported_media_type');
  }
  return { ok: true };
}

// 로그에 남길 헤더 값은 안전한 문자만 남기고 길이를 제한한다 (로그 주입/과다 기록 방지)
const HEADER_LOG_MAX_LENGTH = 64;

export function sanitizeHeaderForLog(value: string | undefined): string {
  if (value === undefined) {
    return '(missing)';
  }
  const cleaned = value.replace(/[^A-Za-z0-9.:/[\]-]/g, '?');
  return cleaned.length > HEADER_LOG_MAX_LENGTH ? `${cleaned.slice(0, HEADER_LOG_MAX_LENGTH)}...` : cleaned;
}

export function registerMutationGuard(fastify: FastifyInstance, allowedHosts: readonly string[], logger: Logger): void {
  const allowedOrigins = buildAllowedOrigins(allowedHosts);
  fastify.addHook('onRequest', (request, reply, done) => {
    const decision = evaluateMutationRequest({ method: request.method, headers: request.headers }, allowedOrigins);
    if (decision.ok) {
      done();
      return;
    }
    logger.warn(
      {
        method: sanitizeHeaderForLog(request.method),
        origin: sanitizeHeaderForLog(headerValue(request.headers.origin)),
        secFetchSite: sanitizeHeaderForLog(headerValue(request.headers['sec-fetch-site'])),
        reason: decision.reason,
      },
      'rejected mutation request',
    );
    // 응답을 보낸 훅은 done을 호출하지 않는다 (이후 단계와 라우트 핸들러를 건너뛴다)
    void reply.code(decision.status).type('application/json; charset=utf-8').send(decision.body);
  });
}
