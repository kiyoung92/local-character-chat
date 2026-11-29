import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import {
  applyResolvedTheme,
  getSystemPrefersDark,
  readStoredThemePreference,
  resolveTheme,
  subscribeSystemTheme,
  writeStoredThemePreference,
} from './theme';
import type { ResolvedTheme, ThemePreference } from './theme';

export interface ThemeState {
  readonly preference: ThemePreference;
  readonly resolved: ResolvedTheme;
  readonly setPreference: (preference: ThemePreference) => void;
}

// 테마 선택 상태. 'system'일 때는 OS 테마 변경(matchMedia change)을 즉시 반영한다.
export function useTheme(): ThemeState {
  const [preference, setPreferenceState] = useState<ThemePreference>(readStoredThemePreference);
  const systemPrefersDark = useSyncExternalStore(subscribeSystemTheme, getSystemPrefersDark);
  const resolved = resolveTheme(preference, systemPrefersDark);

  useEffect(() => {
    applyResolvedTheme(resolved);
  }, [resolved]);

  const setPreference = useCallback((next: ThemePreference) => {
    writeStoredThemePreference(next);
    setPreferenceState(next);
  }, []);

  return { preference, resolved, setPreference };
}
