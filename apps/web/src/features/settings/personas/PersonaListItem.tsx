import type { Persona } from '@lcc/shared';
import { useEffect, useRef, useState } from 'react';

import { useUpdatePersona } from '../../../api/personas';
import { Button } from '../../../components/ui/button';
import { PersonaForm } from './PersonaForm';
import type { PersonaFormSubmit } from './PersonaForm';
import { SAVED_STATUS, SAVE_FAILED_MESSAGE, excerpt } from './messages';

interface PersonaListItemProps {
  readonly persona: Persona;
  // 화면 전체의 polite 상태 영역에 알릴 문구
  readonly onAnnounce: (message: string) => void;
  readonly onRequestDelete: (persona: Persona) => void;
}

// 페르소나 한 줄: 이름, 설명 요약, 기본 배지, 대화 수, 동작 버튼. "수정"을 누르면 이 자리에서 폼으로 바뀐다.
export function PersonaListItem({ persona, onAnnounce, onRequestDelete }: PersonaListItemProps) {
  const updateMutation = useUpdatePersona();
  const [editing, setEditing] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  // 폼을 닫은 뒤 "수정" 버튼으로 포커스를 돌려줄지
  const restoreFocusRef = useRef(false);

  useEffect(() => {
    if (!editing && restoreFocusRef.current) {
      restoreFocusRef.current = false;
      editButtonRef.current?.focus();
    }
  }, [editing]);

  const closeEditor = () => {
    restoreFocusRef.current = true;
    setEditing(false);
  };

  const handleSubmit = async (submit: PersonaFormSubmit): Promise<void> => {
    if (submit.mode !== 'edit') {
      return;
    }
    await updateMutation.mutateAsync({ id: persona.id, request: submit.request });
    closeEditor();
    onAnnounce(SAVED_STATUS);
  };

  const handleToggleDefault = () => {
    if (updateMutation.isPending) {
      return;
    }
    setActionError(undefined);
    onAnnounce('');
    updateMutation.mutate(
      { id: persona.id, request: { isDefault: !persona.isDefault } },
      {
        onSuccess: () => {
          onAnnounce(SAVED_STATUS);
        },
        onError: () => {
          setActionError(SAVE_FAILED_MESSAGE);
        },
      },
    );
  };

  if (editing) {
    return (
      <li className="min-w-0">
        <PersonaForm persona={persona} pending={updateMutation.isPending} onSubmit={handleSubmit} onCancel={closeEditor} />
      </li>
    );
  }

  const description = excerpt(persona.description);

  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="m-0 break-all font-semibold">{persona.name}</h4>
          {persona.isDefault ? (
            <span className="inline-flex whitespace-nowrap rounded-full border border-current px-2.5 py-0.5 text-sm font-semibold text-primary">
              기본
            </span>
          ) : null}
        </div>
        {description === '' ? null : (
          <p className="m-0 whitespace-pre-line break-all text-sm text-muted-foreground">{description}</p>
        )}
        <p className="m-0 text-sm text-muted-foreground">{`대화 ${String(persona.sessionCount)}개`}</p>
      </div>
      {actionError === undefined ? null : (
        <p role="alert" className="m-0 rounded-md border border-status-down-fg bg-status-down-bg px-3 py-2 text-status-down-fg">
          {actionError}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          ref={editButtonRef}
          variant="outline"
          size="sm"
          aria-label={`${persona.name} 수정`}
          onClick={() => {
            setActionError(undefined);
            onAnnounce('');
            setEditing(true);
          }}
        >
          수정
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="aria-disabled:cursor-progress aria-disabled:opacity-75"
          aria-label={`${persona.name} ${persona.isDefault ? '기본 해제' : '기본으로 설정'}`}
          onClick={handleToggleDefault}
          // disabled를 쓰면 요청 중 포커스가 body로 빠지므로 aria-disabled + 핸들러 가드로 막는다
          aria-disabled={updateMutation.isPending ? true : undefined}
          aria-busy={updateMutation.isPending}
        >
          {persona.isDefault ? '기본 해제' : '기본으로 설정'}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          aria-label={`${persona.name} 삭제`}
          onClick={() => {
            onRequestDelete(persona);
          }}
        >
          삭제
        </Button>
      </div>
    </li>
  );
}
