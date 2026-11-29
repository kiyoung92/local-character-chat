import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DARK_MEDIA_QUERY,
  THEME_PREFERENCES,
  THEME_STORAGE_KEY,
  ThemePreferenceSchema,
  applyResolvedTheme,
  getSystemPrefersDark,
  readStoredThemePreference,
  resolveTheme,
  subscribeSystemTheme,
  writeStoredThemePreference,
} from '../src/theme/theme';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

beforeEach(() => {
  resetThemeEnvironment();
  installMatchMedia(false);
});

describe('상수와 스키마', () => {
  it('저장소 키는 lcc.theme이고 선택값은 system/light/dark다', () => {
    expect(THEME_STORAGE_KEY).toBe('lcc.theme');
    expect(THEME_PREFERENCES).toEqual(['system', 'light', 'dark']);
    expect(DARK_MEDIA_QUERY).toBe('(prefers-color-scheme: dark)');
  });

  it('ThemePreferenceSchema는 세 값만 허용한다', () => {
    for (const value of THEME_PREFERENCES) {
      expect(ThemePreferenceSchema.safeParse(value).success).toBe(true);
    }
    for (const value of ['purple', '', 'DARK', null, undefined, 1]) {
      expect(ThemePreferenceSchema.safeParse(value).success, String(value)).toBe(false);
    }
  });
});

describe('resolveTheme', () => {
  it('light/dark는 시스템 설정과 무관하게 그대로다', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('dark', true)).toBe('dark');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('system은 시스템이 다크일 때만 dark다', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });
});

describe('readStoredThemePreference', () => {
  it('저장된 유효한 값을 돌려준다', () => {
    for (const value of THEME_PREFERENCES) {
      window.localStorage.setItem(THEME_STORAGE_KEY, value);
      expect(readStoredThemePreference(), value).toBe(value);
    }
  });

  it('저장된 값이 없으면 system이다', () => {
    expect(readStoredThemePreference()).toBe('system');
  });

  it('잘못된 값(알 수 없는 문자열, 대소문자 다름, 빈 문자열, JSON)은 system으로 본다', () => {
    for (const value of ['purple', 'Dark', 'LIGHT', '', ' dark', '"dark"', 'null', '{}']) {
      window.localStorage.setItem(THEME_STORAGE_KEY, value);
      expect(readStoredThemePreference(), JSON.stringify(value)).toBe('system');
    }
  });

  it('저장소 접근이 예외를 던지면(사생활 보호 모드 등) system이다', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });

    expect(readStoredThemePreference()).toBe('system');
    vi.restoreAllMocks();
  });
});

describe('writeStoredThemePreference', () => {
  it('lcc.theme 키에 값을 저장한다', () => {
    writeStoredThemePreference('dark');
    expect(window.localStorage.getItem('lcc.theme')).toBe('dark');
    writeStoredThemePreference('system');
    expect(window.localStorage.getItem('lcc.theme')).toBe('system');
  });

  it('저장에 실패해도 예외를 던지지 않는다', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });

    expect(() => {
      writeStoredThemePreference('light');
    }).not.toThrow();
    vi.restoreAllMocks();
  });
});

describe('applyResolvedTheme', () => {
  it('dark이면 <html>에 .dark 클래스와 color-scheme: dark를 적용한다', () => {
    applyResolvedTheme('dark');

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });

  it('light이면 .dark를 제거하고 color-scheme: light를 적용한다', () => {
    applyResolvedTheme('dark');
    applyResolvedTheme('light');

    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('같은 값을 반복 적용해도 안전하고 다른 클래스를 지우지 않는다', () => {
    document.documentElement.classList.add('keep-me');

    applyResolvedTheme('dark');
    applyResolvedTheme('dark');

    expect(document.documentElement.className.split(' ').sort()).toEqual(['dark', 'keep-me']);
  });

  it('지정한 요소에 적용할 수 있다', () => {
    const target = document.createElement('div');

    applyResolvedTheme('dark', target);

    expect(target.classList.contains('dark')).toBe(true);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });
});

describe('시스템 테마 구독', () => {
  it('getSystemPrefersDark는 matchMedia 결과를 반영한다', () => {
    installMatchMedia(true);
    expect(getSystemPrefersDark()).toBe(true);
    installMatchMedia(false);
    expect(getSystemPrefersDark()).toBe(false);
  });

  it('subscribeSystemTheme은 change마다 콜백을 부르고 해제하면 멈춘다', () => {
    const query = installMatchMedia(false);
    const onChange = vi.fn();

    const unsubscribe = subscribeSystemTheme(onChange);
    expect(query.listenerCount).toBe(1);
    query.setMatches(true);
    query.setMatches(false);
    expect(onChange).toHaveBeenCalledTimes(2);

    unsubscribe();
    expect(query.listenerCount).toBe(0);
    query.setMatches(true);
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
