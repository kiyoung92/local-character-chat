import { afterEach, describe, expect, it, vi } from 'vitest';

import { OperationAbortedError, OperationTimeoutError, withTimeout } from '../src/index.js';

afterEach(() => {
  vi.useRealTimers();
});

function delayed<T>(value: T, ms: number): Promise<T> {
  return new Promise((resolve) => {
    setTimeout(() => {
      resolve(value);
    }, ms);
  });
}

describe('withTimeout', () => {
  it('제한 시간 안에 끝나면 원래 값을 돌려준다', async () => {
    await expect(withTimeout(delayed('done', 10), 500)).resolves.toBe('done');
  });

  it('제한 시간을 넘기면 OperationTimeoutError로 reject된다', async () => {
    const error = await withTimeout(delayed('late', 300), 30).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(OperationTimeoutError);
    expect(error).toMatchObject({ name: 'OperationTimeoutError', timeoutMs: 30, message: 'operation timed out after 30ms' });
  });

  it('외부 신호가 중단되면 OperationAbortedError로 reject된다 (timeout과 구분)', async () => {
    const controller = new AbortController();
    const pending = withTimeout(delayed('late', 300), 1000, controller.signal);
    setTimeout(() => {
      controller.abort();
    }, 10);
    await expect(pending).rejects.toBeInstanceOf(OperationAbortedError);
  });

  it('이미 중단된 신호로는 즉시 reject되고 원래 promise의 이후 오류도 삼킨다', async () => {
    const controller = new AbortController();
    controller.abort();
    const failing = Promise.reject(new Error('late failure'));

    await expect(withTimeout(failing, 1000, controller.signal)).rejects.toBeInstanceOf(OperationAbortedError);
    // unhandled rejection이 발생하면 vitest가 실행을 실패 처리한다
    await delayed(undefined, 20);
  });

  it('원래 promise가 reject되면 그 오류를 그대로 전달한다', async () => {
    const original = new Error('boom');
    await expect(withTimeout(Promise.reject(original), 500)).rejects.toBe(original);
  });

  it('제한 시간 이후에 원래 promise가 reject되어도 unhandled rejection이 없다', async () => {
    const late = new Promise<never>((_, reject) => {
      setTimeout(() => {
        reject(new Error('after timeout'));
      }, 60);
    });
    await expect(withTimeout(late, 10)).rejects.toBeInstanceOf(OperationTimeoutError);
    await delayed(undefined, 120);
  });
});
