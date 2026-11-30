import { newMessageId } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import { GenerationRegistry, SHUTTING_DOWN_MESSAGE, shuttingDownException } from '../src/chat/generation-registry.js';

// 이 프로세스에서 살아 있는 생성 목록 (AC7, AC16): 예약 = 살아 있음, 해제, 모두 중단

describe('GenerationRegistry', () => {
  it('reserve 즉시 살아 있는 것으로 본다 (러너 시작 전에도 409 판정에 걸린다)', () => {
    const registry = new GenerationRegistry();
    const id = newMessageId();

    expect(registry.isLive(id)).toBe(false);
    registry.reserve(id);

    expect(registry.isLive(id)).toBe(true);
    expect(registry.size).toBe(1);
  });

  it('같은 ID를 두 번 예약하면 오류다', () => {
    const registry = new GenerationRegistry();
    const id = newMessageId();
    registry.reserve(id);

    expect(() => {
      registry.reserve(id);
    }).toThrow('already registered');
  });

  it('release하면 더는 살아 있지 않다 (없는 ID의 release는 무해하다)', () => {
    const registry = new GenerationRegistry();
    const id = newMessageId();
    registry.reserve(id);

    registry.release(id);
    registry.release(newMessageId());

    expect(registry.isLive(id)).toBe(false);
    expect(registry.size).toBe(0);
  });

  it('isLive는 메서드를 분리해 콜백으로 넘겨도 동작한다 (저장소에 넘기는 형태)', () => {
    const registry = new GenerationRegistry();
    const id = newMessageId();
    registry.reserve(id);
    const { isLive } = registry;

    expect(isLive(id)).toBe(true);
  });

  it('activate는 예약 상태를 러너의 컨트롤러로 바꾸고 계속 살아 있다', () => {
    const registry = new GenerationRegistry();
    const id = newMessageId();
    registry.reserve(id);

    registry.activate(id, new AbortController());

    expect(registry.isLive(id)).toBe(true);
    expect(registry.size).toBe(1);
  });

  it('abortAll은 활성화된 러너만 주어진 사유로 중단하고 중단한 수를 돌려준다 (예약만 된 것은 건드리지 않는다)', () => {
    const registry = new GenerationRegistry();
    const [a, b, reservedOnly] = [newMessageId(), newMessageId(), newMessageId()];
    const first = new AbortController();
    const second = new AbortController();
    registry.reserve(a);
    registry.reserve(b);
    registry.reserve(reservedOnly);
    registry.activate(a, first);
    registry.activate(b, second);
    const reason = new Error('example shutdown');

    expect(registry.abortAll(reason)).toBe(2);

    expect(first.signal.aborted).toBe(true);
    expect(first.signal.reason).toBe(reason);
    expect(second.signal.reason).toBe(reason);
    expect(registry.isLive(reservedOnly)).toBe(true);
  });

  it('이미 중단된 러너는 다시 세지 않는다 (abortAll을 두 번 호출)', () => {
    const registry = new GenerationRegistry();
    const id = newMessageId();
    registry.reserve(id);
    registry.activate(id, new AbortController());

    expect(registry.abortAll(new Error('first'))).toBe(1);
    expect(registry.abortAll(new Error('second'))).toBe(0);
  });

  describe('종료 창 (beginShutdown)', () => {
    it('처음에는 종료 중이 아니고, beginShutdown 뒤에는 shuttingDown이다', () => {
      const registry = new GenerationRegistry();

      expect(registry.shuttingDown).toBe(false);
      registry.beginShutdown(new Error('stop'));

      expect(registry.shuttingDown).toBe(true);
    });

    it('beginShutdown은 실행 중인 러너를 사유로 중단하고 수를 돌려준다', () => {
      const registry = new GenerationRegistry();
      const running = new AbortController();
      const id = newMessageId();
      registry.reserve(id);
      registry.activate(id, running);
      const reason = new Error('stop');

      expect(registry.beginShutdown(reason)).toBe(1);

      expect(running.signal.aborted).toBe(true);
      expect(running.signal.reason).toBe(reason);
    });

    it('종료 시작 뒤에 activate되는 러너는 같은 사유로 즉시 중단된다', () => {
      const registry = new GenerationRegistry();
      const reason = new Error('stop');
      registry.beginShutdown(reason);
      const id = newMessageId();
      const late = new AbortController();

      registry.reserve(id);
      registry.activate(id, late);

      expect(late.signal.aborted).toBe(true);
      expect(late.signal.reason).toBe(reason);
    });

    it('종료 전에 activate된 러너는 건드리지 않는다 (종료 전 상태 확인)', () => {
      const registry = new GenerationRegistry();
      const id = newMessageId();
      const running = new AbortController();
      registry.reserve(id);
      registry.activate(id, running);

      expect(running.signal.aborted).toBe(false);
    });

    it('beginShutdown을 다시 불러도 처음 사유가 유지된다', () => {
      const registry = new GenerationRegistry();
      const first = new Error('first');
      registry.beginShutdown(first);
      const id = newMessageId();
      const late = new AbortController();
      registry.reserve(id);

      registry.beginShutdown(new Error('second'));
      registry.activate(id, late);

      expect(late.signal.reason).toBe(first);
    });

    it('shuttingDownException은 503 SERVICE_UNAVAILABLE 한국어 안내다', () => {
      const error = shuttingDownException();

      expect(error.getStatus()).toBe(503);
      expect(error.body).toEqual({ error: { code: 'SERVICE_UNAVAILABLE', message: SHUTTING_DOWN_MESSAGE } });
      expect(SHUTTING_DOWN_MESSAGE).toBe('서버가 종료되는 중입니다. 잠시 후 다시 시도하세요.');
    });
  });
});
