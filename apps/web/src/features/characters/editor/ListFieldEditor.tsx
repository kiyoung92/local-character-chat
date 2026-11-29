import { useEffect, useId, useRef } from 'react';

import { Button } from '../../../components/ui/button';
import { Textarea } from '../../../components/ui/textarea';
import { nextListKey } from './form-state';
import type { ListErrors, ListItem } from './form-state';

export type ListChange =
  | { readonly kind: 'edit'; readonly key: number }
  | { readonly kind: 'add'; readonly key: number }
  | { readonly kind: 'remove'; readonly key: number };

interface ListFieldEditorProps {
  // 목록 이름 (예: '대체 인사'). 항목 라벨은 '대체 인사 1', 삭제 버튼은 '대체 인사 1 삭제'가 된다.
  readonly label: string;
  readonly items: readonly ListItem[];
  readonly maxCount: number;
  readonly maxEntryLength: number;
  readonly errors: ListErrors;
  // 목록 아래 안내 문구 (선택)
  readonly hint?: string;
  readonly rows?: number;
  readonly onChange: (items: readonly ListItem[], change: ListChange) => void;
}

type PendingFocus = { readonly kind: 'item'; readonly key: number } | { readonly kind: 'add' } | null;

// 문자열 목록 편집기 (대체 인사, 예시 대화). 순서 변경은 없다.
// 추가하면 새 항목에, 삭제하면 다음 → 이전 항목 → 추가 버튼 순으로 포커스를 옮긴다.
export function ListFieldEditor({ label, items, maxCount, maxEntryLength, errors, hint, rows = 4, onChange }: ListFieldEditorProps) {
  const baseId = useId();
  const hintId = `${baseId}-hint`;
  const listErrorId = `${baseId}-list-error`;
  const limitId = `${baseId}-limit`;
  const textareaRefs = useRef(new Map<number, HTMLTextAreaElement>());
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRef = useRef<PendingFocus>(null);

  // 추가/삭제로 다시 그린 뒤 포커스를 옮긴다
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending === null) {
      return;
    }
    pendingFocusRef.current = null;
    if (pending.kind === 'add') {
      addButtonRef.current?.focus();
      return;
    }
    textareaRefs.current.get(pending.key)?.focus();
  });

  const atMax = items.length >= maxCount;

  const add = () => {
    if (atMax) {
      return;
    }
    const key = nextListKey(items);
    pendingFocusRef.current = { kind: 'item', key };
    onChange([...items, { key, value: '' }], { kind: 'add', key });
  };

  const remove = (index: number) => {
    const target = items[index];
    if (target === undefined) {
      return;
    }
    const neighbor = items[index + 1] ?? items[index - 1];
    pendingFocusRef.current = neighbor === undefined ? { kind: 'add' } : { kind: 'item', key: neighbor.key };
    onChange(
      items.filter((item) => item.key !== target.key),
      { kind: 'remove', key: target.key },
    );
  };

  const edit = (key: number, value: string) => {
    onChange(
      items.map((item) => (item.key === key ? { key, value } : item)),
      { kind: 'edit', key },
    );
  };

  const describedBy = [errors.list === undefined ? undefined : listErrorId, hint === undefined ? undefined : hintId]
    .filter((id) => id !== undefined)
    .join(' ');

  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0" aria-describedby={describedBy === '' ? undefined : describedBy}>
      <legend className="mb-1 p-0 font-medium">{label}</legend>
      {hint === undefined ? null : (
        <p id={hintId} className="m-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {hint}
        </p>
      )}
      {errors.list === undefined ? null : (
        // 목록 전체 오류에는 입력란이 없으므로 이 문구에 포커스를 둔다 (data-focus-on-error)
        <p id={listErrorId} tabIndex={-1} data-focus-on-error="" className="m-0 text-sm text-destructive-text">
          {errors.list}
        </p>
      )}
      {items.length === 0 ? null : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {items.map((item, index) => {
            const itemLabel = `${label} ${String(index + 1)}`;
            const inputId = `${baseId}-item-${String(item.key)}`;
            const counterId = `${inputId}-counter`;
            const errorId = `${inputId}-error`;
            const error = errors.items.get(item.key);
            return (
              <li key={item.key} className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={inputId} className="text-sm font-medium">
                    {itemLabel}
                  </label>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`${itemLabel} 삭제`}
                    onClick={() => {
                      remove(index);
                    }}
                  >
                    삭제
                  </Button>
                </div>
                <Textarea
                  ref={(element) => {
                    if (element === null) {
                      textareaRefs.current.delete(item.key);
                    } else {
                      textareaRefs.current.set(item.key, element);
                    }
                  }}
                  id={inputId}
                  value={item.value}
                  rows={rows}
                  onChange={(event) => {
                    edit(item.key, event.target.value);
                  }}
                  aria-invalid={error === undefined ? undefined : true}
                  aria-describedby={error === undefined ? counterId : `${errorId} ${counterId}`}
                />
                {error === undefined ? null : (
                  <p id={errorId} className="m-0 text-sm text-destructive-text">
                    {error}
                  </p>
                )}
                <p id={counterId} className="m-0 text-sm text-muted-foreground">
                  {`${String(item.value.length)}/${String(maxEntryLength)}`}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          ref={addButtonRef}
          variant="outline"
          size="sm"
          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          onClick={add}
          // disabled를 쓰지 않는다: 마지막 항목을 삭제해 포커스가 여기로 올 수 있고, 이유(최대 개수)를 읽을 수 있어야 한다
          aria-disabled={atMax ? true : undefined}
          aria-describedby={atMax ? limitId : undefined}
        >
          {`${label} 추가`}
        </Button>
        {atMax ? (
          <p id={limitId} className="m-0 text-sm text-muted-foreground">
            {`최대 ${String(maxCount)}개까지 추가할 수 있습니다.`}
          </p>
        ) : null}
      </div>
    </fieldset>
  );
}
