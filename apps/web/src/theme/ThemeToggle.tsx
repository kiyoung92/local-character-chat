import { useId } from 'react';

import { THEME_PREFERENCES, ThemePreferenceSchema } from './theme';
import type { ChangeEvent } from 'react';
import type { ResolvedTheme, ThemePreference } from './theme';

const PREFERENCE_LABELS: Record<ThemePreference, string> = {
  system: '시스템',
  light: '라이트',
  dark: '다크',
};

const RESOLVED_LABELS: Record<ResolvedTheme, string> = {
  light: '라이트',
  dark: '다크',
};

interface ThemeToggleProps {
  readonly preference: ThemePreference;
  readonly resolved: ResolvedTheme;
  readonly onChange: (preference: ThemePreference) => void;
}

// 시스템 / 라이트 / 다크 세그먼트 컨트롤. 네이티브 라디오 그룹이라 방향키·Tab으로 조작할 수 있다.
export function ThemeToggle({ preference, resolved, onChange }: ThemeToggleProps) {
  const name = useId();
  const statusId = useId();

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const parsed = ThemePreferenceSchema.safeParse(event.currentTarget.value);
    if (parsed.success) {
      onChange(parsed.data);
    }
  };

  const currentText =
    preference === 'system'
      ? `현재: 시스템 (${RESOLVED_LABELS[resolved]})`
      : `현재: ${PREFERENCE_LABELS[preference]}`;

  return (
    <fieldset className="theme-toggle" aria-describedby={statusId}>
      <legend className="theme-toggle__legend">테마</legend>
      <div className="theme-toggle__options">
        {THEME_PREFERENCES.map((option) => (
          <label key={option} className="theme-toggle__option">
            <input
              className="theme-toggle__input"
              type="radio"
              name={name}
              value={option}
              checked={preference === option}
              onChange={handleChange}
            />
            <span className="theme-toggle__label">{PREFERENCE_LABELS[option]}</span>
          </label>
        ))}
      </div>
      <span id={statusId} className="theme-toggle__current">
        {currentText}
      </span>
    </fieldset>
  );
}
