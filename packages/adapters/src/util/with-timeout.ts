// AbortSignal을 받지 않는 비동기 작업(예: Kafka admin 호출)에 제한 시간을 건다.
// 제한 시간이 지나도 원래 작업은 취소되지 않으므로, 호출자가 필요한 정리(disconnect 등)를 해야 한다.

export class OperationTimeoutError extends Error {
  override readonly name = 'OperationTimeoutError';

  constructor(readonly timeoutMs: number) {
    super(`operation timed out after ${String(timeoutMs)}ms`);
  }
}

export class OperationAbortedError extends Error {
  override readonly name = 'OperationAbortedError';

  constructor() {
    super('operation aborted');
  }
}

function noop(): void {
  // 의도적으로 아무것도 하지 않는다
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted === true) {
    // 원래 promise가 나중에 reject돼도 unhandled rejection이 되지 않게 한다
    promise.then(noop, noop);
    return Promise.reject(new OperationAbortedError());
  }

  return new Promise<T>((resolve, reject) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combined = signal === undefined ? timeoutSignal : AbortSignal.any([timeoutSignal, signal]);

    const onAbort = (): void => {
      reject(timeoutSignal.aborted ? new OperationTimeoutError(timeoutMs) : new OperationAbortedError());
    };
    combined.addEventListener('abort', onAbort, { once: true });

    // 거부 핸들러를 항상 붙이므로 제한 시간 후의 reject도 unhandled rejection이 되지 않는다
    promise.then(
      (value) => {
        combined.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        combined.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
