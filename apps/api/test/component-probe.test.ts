import { OperationAbortedError } from '@lcc/adapters';
import { describe, expect, it } from 'vitest';

import {
  HEALTH_ERROR_MESSAGES,
  classifyError,
  describeError,
  down,
  elapsedSince,
  roundLatency,
} from '../src/health/probes/component-probe.js';

function errorWithCode(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

describe('classifyError', () => {
  it('타임아웃 계열(이름 또는 메시지)은 TIMEOUT이다', () => {
    expect(classifyError(new DOMException('x', 'TimeoutError'))).toBe('TIMEOUT');
    expect(classifyError(new Error('Connection timeout exceeded'))).toBe('TIMEOUT');
    expect(classifyError(new Error('operation timed out after 2000ms'))).toBe('TIMEOUT');
    const named = new Error('slow');
    named.name = 'OperationTimeoutError';
    expect(classifyError(named)).toBe('TIMEOUT');
  });

  it('연결 오류 코드는 CONNECTION_FAILED다', () => {
    for (const code of ['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', '57P01', '57P03']) {
      expect(classifyError(errorWithCode('boom', code)), code).toBe('CONNECTION_FAILED');
    }
  });

  it('연결을 암시하는 오류 이름/메시지는 CONNECTION_FAILED다', () => {
    const named = new Error('x');
    named.name = 'KafkaJSConnectionError';
    expect(classifyError(named)).toBe('CONNECTION_FAILED');
    expect(classifyError(new Error('Broker transport failure'))).toBe('CONNECTION_FAILED');
    expect(classifyError(new Error('Connection terminated unexpectedly'))).toBe('CONNECTION_FAILED');
    expect(classifyError(new Error('failed to connect'))).toBe('CONNECTION_FAILED');
  });

  it('그 밖의 오류와 Error가 아닌 값은 UNKNOWN이다', () => {
    expect(classifyError(new Error('something else'))).toBe('UNKNOWN');
    expect(classifyError(errorWithCode('x', 'EACCES'))).toBe('UNKNOWN');
    expect(classifyError('string')).toBe('UNKNOWN');
    expect(classifyError(null)).toBe('UNKNOWN');
    expect(classifyError(undefined)).toBe('UNKNOWN');
    expect(classifyError({ code: 'ECONNREFUSED' })).toBe('UNKNOWN');
  });
});

describe('classifyError (중단 신호 구분)', () => {
  const timeoutSignal = (): AbortSignal => AbortSignal.abort(new DOMException('t', 'TimeoutError'));

  it('OperationAbortedError는 신호가 TimeoutError로 중단된 경우에만 TIMEOUT이다', () => {
    expect(classifyError(new OperationAbortedError(), timeoutSignal())).toBe('TIMEOUT');
  });

  it('OperationAbortedError는 다른 이유로 중단된 신호나 신호가 없으면 UNKNOWN이다', () => {
    expect(classifyError(new OperationAbortedError(), AbortSignal.abort())).toBe('UNKNOWN');
    expect(classifyError(new OperationAbortedError(), AbortSignal.abort(new DOMException('x', 'AbortError')))).toBe('UNKNOWN');
    expect(classifyError(new OperationAbortedError())).toBe('UNKNOWN');
    expect(classifyError(new OperationAbortedError(), new AbortController().signal)).toBe('UNKNOWN');
  });

  it('DOMException AbortError도 같은 규칙을 따른다', () => {
    const abortError = (): DOMException => new DOMException('aborted', 'AbortError');
    expect(classifyError(abortError(), timeoutSignal())).toBe('TIMEOUT');
    expect(classifyError(abortError(), AbortSignal.abort())).toBe('UNKNOWN');
    expect(classifyError(abortError())).toBe('UNKNOWN');
  });
});

describe('down', () => {
  it('컴포넌트 이름을 접두사로 붙인 고정 메시지를 만든다', () => {
    expect(down('TIMEOUT', 2000, 'kafka')).toEqual({
      status: 'down',
      latencyMs: 2000,
      error: { code: 'TIMEOUT', message: 'kafka: health check timed out' },
    });
  });

  it('컴포넌트 이름이 없으면 접두사 없이 고정 메시지만 쓴다', () => {
    expect(down('UNKNOWN', 1).error.message).toBe(HEALTH_ERROR_MESSAGES.UNKNOWN);
  });

  it('메시지는 코드별 고정 문자열이다 (원본 오류 내용이 들어갈 자리가 없다)', () => {
    expect(HEALTH_ERROR_MESSAGES).toEqual({
      TIMEOUT: 'health check timed out',
      CONNECTION_FAILED: 'connection failed',
      INVALID_RESPONSE: 'unexpected response',
      UNKNOWN: 'health check failed',
    });
  });

  it('지연 시간은 반올림하고 음수는 0으로 만든다', () => {
    expect(down('UNKNOWN', 12.6).latencyMs).toBe(13);
    expect(down('UNKNOWN', -5).latencyMs).toBe(0);
    expect(roundLatency(0.4)).toBe(0);
  });
});

describe('elapsedSince', () => {
  it('시작 시점 이후 경과 시간(ms)을 정수로 돌려준다', () => {
    const elapsed = elapsedSince(performance.now() - 50);
    expect(Number.isInteger(elapsed)).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(50);
    expect(elapsed).toBeLessThan(500);
  });
});

describe('describeError (서버 로그용 요약)', () => {
  it('이름, 코드, 메시지만 담고 스택은 담지 않는다', () => {
    const summary = describeError(errorWithCode('refused', 'ECONNREFUSED'));
    expect(summary).toEqual({ name: 'Error', code: 'ECONNREFUSED', message: 'refused' });
    expect(Object.keys(summary)).not.toContain('stack');
  });

  it('코드가 없으면 code 키 자체가 없다', () => {
    expect(describeError(new TypeError('bad'))).toEqual({ name: 'TypeError', message: 'bad' });
  });

  it('숫자 코드도 문자열로 바꾼다', () => {
    expect(describeError(Object.assign(new Error('x'), { code: 42 }))).toEqual({ name: 'Error', code: '42', message: 'x' });
  });

  it('Error가 아닌 값은 내용을 노출하지 않는다', () => {
    expect(describeError('example string')).toEqual({ name: 'string', message: 'non-error value thrown' });
    expect(describeError(null)).toEqual({ name: 'object', message: 'non-error value thrown' });
  });
});
