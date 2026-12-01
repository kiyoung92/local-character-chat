import { afterEach, describe, expect, it, vi } from 'vitest';

import { isCoarsePointer, legacyKeyCode, shouldSubmit } from '../src/features/sessions/chat/composer-keys';
import type { ComposerKeyEvent } from '../src/features/sessions/chat/composer-keys';

// 입력창 키 규칙 (AC34, DQ4-A): Enter 전송, Shift+Enter 줄바꿈, IME 조합 보호, 터치 기기

afterEach(() => {
  vi.unstubAllGlobals();
});

function key(overrides: Partial<ComposerKeyEvent> = {}): ComposerKeyEvent {
  return { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13, ...overrides };
}

describe('shouldSubmit', () => {
  it('세밀한 포인터에서 Enter는 보낸다', () => {
    expect(shouldSubmit(key(), false)).toBe(true);
  });

  it('Shift+Enter는 보내지 않는다 (줄바꿈)', () => {
    expect(shouldSubmit(key({ shiftKey: true }), false)).toBe(false);
  });

  it('IME 조합 중(isComposing)이면 보내지 않는다', () => {
    expect(shouldSubmit(key({ isComposing: true }), false)).toBe(false);
  });

  it('keyCode 229(조합 처리 키)이면 isComposing이 false여도 보내지 않는다', () => {
    expect(shouldSubmit(key({ keyCode: 229 }), false)).toBe(false);
  });

  it('거친 포인터(터치)에서는 Enter도 보내지 않는다 (줄바꿈, 보내기는 버튼으로)', () => {
    expect(shouldSubmit(key(), true)).toBe(false);
  });

  it('Enter가 아닌 키는 보내지 않는다', () => {
    for (const other of ['a', ' ', 'Tab', 'Escape', 'NumpadEnter', 'enter']) {
      expect(shouldSubmit(key({ key: other }), false), other).toBe(false);
    }
  });

  it('조건이 겹쳐도 보내지 않는다', () => {
    expect(shouldSubmit(key({ shiftKey: true, isComposing: true, keyCode: 229 }), true)).toBe(false);
  });

  it('keyCode가 229가 아닌 다른 값이면 막지 않는다 (예: 13, 0)', () => {
    expect(shouldSubmit(key({ keyCode: 13 }), false)).toBe(true);
    expect(shouldSubmit(key({ keyCode: 0 }), false)).toBe(true);
  });
});

describe('isCoarsePointer', () => {
  it('(pointer: coarse)가 맞으면 true, 아니면 false이다', () => {
    const matchMedia = vi.fn((query: string) => ({ matches: query === '(pointer: coarse)' }));
    vi.stubGlobal('matchMedia', matchMedia);

    expect(isCoarsePointer()).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith('(pointer: coarse)');

    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(isCoarsePointer()).toBe(false);
  });

  it('matchMedia가 없는 환경(jsdom 등)에서는 false이다', () => {
    vi.stubGlobal('matchMedia', undefined);

    expect(isCoarsePointer()).toBe(false);
  });
});

describe('legacyKeyCode', () => {
  // jsdom의 KeyboardEvent는 keyCode 초기값을 받지 않으므로 속성을 직접 정의한다
  function keydown(keyCode?: unknown): KeyboardEvent {
    const event = new KeyboardEvent('keydown', { key: 'Enter' });
    if (keyCode !== undefined) {
      Object.defineProperty(event, 'keyCode', { configurable: true, value: keyCode });
    }
    return event;
  }

  it.each([13, 229, 0])('숫자 keyCode %i를 그대로 돌려준다', (keyCode) => {
    expect(legacyKeyCode(keydown(keyCode))).toBe(keyCode);
  });

  it('keyCode를 지정하지 않으면 0이다', () => {
    expect(legacyKeyCode(keydown())).toBe(0);
  });

  it.each([
    ['문자열', '229'],
    ['null', null],
    ['undefined', undefined],
    ['객체', {}],
  ])('keyCode가 숫자가 아니면(%s) 0이다', (_label, value) => {
    const event = new KeyboardEvent('keydown', { key: 'Enter' });
    Object.defineProperty(event, 'keyCode', { configurable: true, value });
    expect(legacyKeyCode(event)).toBe(0);
  });
});
