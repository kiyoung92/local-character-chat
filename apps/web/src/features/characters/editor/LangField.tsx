import { CHARACTER_LANGS } from '@lcc/shared';
import type { CharacterLang } from '@lcc/shared';
import { useId } from 'react';

import { CHARACTER_LANG_LABELS, FIELD_LABELS } from '../labels';

interface LangFieldProps {
  readonly value: CharacterLang;
  readonly error: string | undefined;
  readonly onChange: (lang: CharacterLang) => void;
}

// 캐릭터 언어 선택 (라디오 그룹). 오류가 있으면 선택된 라디오에 aria-invalid를 붙여 포커스 대상으로 삼는다.
export function LangField({ value, error, onChange }: LangFieldProps) {
  const baseId = useId();
  const errorId = `${baseId}-error`;
  const name = `${baseId}-lang`;

  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0" aria-describedby={error === undefined ? undefined : errorId}>
      <legend className="mb-1 p-0 font-medium">{FIELD_LABELS.lang}</legend>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {CHARACTER_LANGS.map((lang) => {
          const id = `${baseId}-${lang}`;
          return (
            <div key={lang} className="flex items-center gap-2">
              <input
                id={id}
                type="radio"
                name={name}
                value={lang}
                checked={value === lang}
                onChange={() => {
                  onChange(lang);
                }}
                aria-invalid={error !== undefined && value === lang ? true : undefined}
                className="size-4 accent-primary focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
              <label htmlFor={id} lang={lang}>
                {CHARACTER_LANG_LABELS[lang]}
              </label>
            </div>
          );
        })}
      </div>
      {error === undefined ? null : (
        <p id={errorId} className="m-0 text-sm text-destructive-text">
          {error}
        </p>
      )}
    </fieldset>
  );
}
