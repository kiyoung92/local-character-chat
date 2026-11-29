import { z } from 'zod';

// 테마 선택값과 적용 규칙. index.html의 인라인 스크립트와 같은 규칙을 따라야 한다.

export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;
export const ThemePreferenceSchema = z.enum(THEME_PREFERENCES);
export type ThemePreference = z.infer<typeof ThemePreferenceSchema>;
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'lcc.theme';
export const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)';

// 저장값을 zod로 검증한다. 없거나 잘못된 값, 저장소 접근 실패는 모두 'system'으로 본다.
export function readStoredThemePreference(): ThemePreference {
  try {
    const parsed = ThemePreferenceSchema.safeParse(window.localStorage.getItem(THEME_STORAGE_KEY));
    return parsed.success ? parsed.data : 'system';
  } catch {
    return 'system';
  }
}

// 저장 실패(사생활 보호 모드 등)는 무시한다. 현재 탭에서는 상태로 계속 동작한다.
export function writeStoredThemePreference(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // 저장할 수 없어도 화면 테마 전환은 유지한다
  }
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  switch (preference) {
    case 'light':
      return 'light';
    case 'dark':
      return 'dark';
    case 'system':
      return systemPrefersDark ? 'dark' : 'light';
  }
}

// <html>에 .dark 클래스와 color-scheme을 적용한다 (M1 Tailwind v4도 같은 .dark 클래스를 쓴다)
export function applyResolvedTheme(theme: ResolvedTheme, root: HTMLElement = document.documentElement): void {
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
}

export function getSystemPrefersDark(): boolean {
  return window.matchMedia(DARK_MEDIA_QUERY).matches;
}

export function subscribeSystemTheme(onChange: () => void): () => void {
  const mediaQuery = window.matchMedia(DARK_MEDIA_QUERY);
  mediaQuery.addEventListener('change', onChange);
  return () => {
    mediaQuery.removeEventListener('change', onChange);
  };
}
