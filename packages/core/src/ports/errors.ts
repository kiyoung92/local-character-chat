// 포트 공통 오류. 예상된 실패는 예외 대신 Result<T, PortError>로 반환한다.
// kind로 판별하며, 처리하는 쪽은 switch + assertNever로 모든 경우를 다뤄야 한다.

export interface TimeoutError {
  readonly kind: 'timeout';
  readonly message: string;
  readonly timeoutMs: number;
}

// 호출자의 AbortSignal로 중단됨
export interface AbortedError {
  readonly kind: 'aborted';
  readonly message: string;
}

// 연결 실패 등 의존 서비스에 도달할 수 없음
export interface UnavailableError {
  readonly kind: 'unavailable';
  readonly message: string;
}

// 의존 서비스 응답이 계약(스키마)과 다름
export interface InvalidResponseError {
  readonly kind: 'invalid_response';
  readonly message: string;
}

export interface NotFoundError {
  readonly kind: 'not_found';
  readonly message: string;
  readonly resource: string;
}

// 유일성/동시성 충돌
export interface ConflictError {
  readonly kind: 'conflict';
  readonly message: string;
}

export interface UnknownPortError {
  readonly kind: 'unknown';
  readonly message: string;
}

export type PortError =
  | TimeoutError
  | AbortedError
  | UnavailableError
  | InvalidResponseError
  | NotFoundError
  | ConflictError
  | UnknownPortError;

export type PortErrorKind = PortError['kind'];
