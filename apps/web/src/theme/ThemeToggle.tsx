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
    <fieldset className="m-0 flex flex-wrap items-center gap-x-3 gap-y-2 border-0 p-0" aria-describedby={statusId}>
      <legend className="float-left mr-1 p-0 text-sm text-muted-foreground">테마</legend>
      {/* 포커스 표시: 그룹 바깥 링(헤더 배경과 대비) + 옵션 안쪽 링(선택 채움과 대비).
          그룹이 overflow-hidden이라 옵션 자체에 양수 offset 외곽선을 그리면 잘린다. */}
      <div className="inline-flex overflow-hidden rounded-lg border border-border has-[input:focus-visible]:outline-3 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-ring">
        {THEME_PREFERENCES.map((option) => (
          <label key={option} className="relative inline-flex border-border not-first:border-l">
            <input
              className="peer absolute inset-0 m-0 cursor-pointer opacity-0"
              type="radio"
              name={name}
              value={option}
              checked={preference === option}
              onChange={handleChange}
            />
            <span className="bg-card px-3 py-1.5 text-sm text-foreground peer-checked:bg-primary peer-checked:font-semibold peer-checked:text-primary-foreground peer-focus-visible:shadow-[inset_0_0_0_3px_var(--ring)] peer-checked:peer-focus-visible:shadow-[inset_0_0_0_2px_var(--primary),inset_0_0_0_4px_var(--primary-foreground)]">
              {PREFERENCE_LABELS[option]}
            </span>
          </label>
        ))}
      </div>
      <span id={statusId} className="text-sm text-muted-foreground">
        {currentText}
      </span>
    </fieldset>
  );
}
