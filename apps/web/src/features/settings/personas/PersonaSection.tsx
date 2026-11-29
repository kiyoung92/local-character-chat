import type { Persona } from '@lcc/shared';
import { useEffect, useRef, useState } from 'react';

import { ApiClientError } from '../../../api/client';
import { useCreatePersona, useDeletePersona, usePersonasQuery } from '../../../api/personas';
import { EmptyState } from '../../../components/EmptyState';
import { Button } from '../../../components/ui/button';
import { DeletePersonaDialog } from './DeletePersonaDialog';
import { PersonaForm } from './PersonaForm';
import type { PersonaFormSubmit } from './PersonaForm';
import { PersonaListItem } from './PersonaListItem';
import { ALREADY_DELETED_STATUS, DELETED_STATUS, DELETE_FAILED_MESSAGE, SAVED_STATUS } from './messages';

const ADD_LABEL = '페르소나 추가';

// 설정 화면의 페르소나 관리 영역: 목록, 추가/수정 폼, 기본 지정, 삭제 확인
export function PersonaSection() {
  const { data, error, isFetching, refetch } = usePersonasQuery();
  const createMutation = useCreatePersona();
  const deleteMutation = useDeletePersona();
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Persona | null>(null);
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState('');
  // 목록이 있으면 머리글의, 비었으면 빈 상태 안의 "페르소나 추가" 버튼 (항상 하나만 그려진다)
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const focusAddRef = useRef(false);

  // 폼을 닫거나 삭제한 뒤 "페르소나 추가" 버튼으로 포커스를 옮긴다 (대화상자의 포커스 복원보다 뒤에 실행된다)
  useEffect(() => {
    if (focusAddRef.current && addButtonRef.current !== null) {
      focusAddRef.current = false;
      addButtonRef.current.focus();
    }
  });

  const openCreate = () => {
    setStatus('');
    setCreating(true);
  };

  const closeCreate = () => {
    focusAddRef.current = true;
    setCreating(false);
  };

  // 새 페르소나는 기본으로 지정하지 않는다 (목록에서 "기본으로 설정"으로 지정)
  const handleCreate = async (submit: PersonaFormSubmit): Promise<void> => {
    if (submit.mode !== 'create') {
      return;
    }
    await createMutation.mutateAsync(submit.request);
    closeCreate();
    setStatus(SAVED_STATUS);
  };

  const requestDelete = (persona: Persona) => {
    setStatus('');
    setDeleteError(undefined);
    setDeleteTarget(persona);
  };

  const closeDelete = () => {
    if (deleteMutation.isPending) {
      return;
    }
    setDeleteTarget(null);
    setDeleteError(undefined);
  };

  const confirmDelete = (persona: Persona) => {
    if (deleteMutation.isPending) {
      return;
    }
    setDeleteError(undefined);
    deleteMutation.mutate(persona.id, {
      onSuccess: () => {
        focusAddRef.current = true;
        setDeleteTarget(null);
        setStatus(DELETED_STATUS);
      },
      onError: (deleteFailure) => {
        // 이미 삭제된 경우(404): 목록은 다시 불러오므로 대화상자를 닫고 알린다
        if (deleteFailure instanceof ApiClientError && deleteFailure.status === 404) {
          focusAddRef.current = true;
          setDeleteTarget(null);
          setStatus(ALREADY_DELETED_STATUS);
          return;
        }
        setDeleteError(DELETE_FAILED_MESSAGE);
      },
    });
  };

  const items = data?.items ?? [];
  const showHeaderAdd = !creating && data !== undefined && items.length > 0;

  return (
    <section aria-labelledby="persona-section-title" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 id="persona-section-title" className="m-0 text-xl font-semibold">
          페르소나
        </h3>
        {showHeaderAdd ? (
          <Button ref={addButtonRef} onClick={openCreate}>
            {ADD_LABEL}
          </Button>
        ) : null}
      </div>
      <p className="m-0 text-sm text-muted-foreground">대화에서 내가 맡을 인물입니다. 기본 페르소나는 새 대화에 먼저 선택됩니다.</p>

      {/* 저장/삭제 결과를 스크린 리더에 알린다 */}
      <div role="status" aria-live="polite" className="text-sm text-muted-foreground">
        {status}
      </div>

      {creating ? <PersonaForm pending={createMutation.isPending} onSubmit={handleCreate} onCancel={closeCreate} /> : null}

      {data === undefined ? (
        error === null ? (
          <p className="m-0 text-muted-foreground">불러오는 중…</p>
        ) : (
          <div
            role="alert"
            className="flex flex-col items-start gap-3 rounded-lg border border-status-down-fg bg-status-down-bg px-4 py-3 text-status-down-fg"
          >
            <p className="m-0 font-bold">페르소나 목록을 불러오지 못했습니다.</p>
            <Button
              variant="outline"
              onClick={() => {
                void refetch();
              }}
              disabled={isFetching}
              aria-busy={isFetching}
            >
              다시 시도
            </Button>
          </div>
        )
      ) : items.length === 0 ? (
        creating ? null : (
          <EmptyState
            title="아직 페르소나가 없습니다"
            description="대화에서 쓸 페르소나를 추가하세요."
            action={
              <Button ref={addButtonRef} onClick={openCreate}>
                {ADD_LABEL}
              </Button>
            }
          />
        )
      ) : (
        <ul aria-labelledby="persona-section-title" className="m-0 grid list-none gap-3 p-0">
          {items.map((persona) => (
            <PersonaListItem key={persona.id} persona={persona} onAnnounce={setStatus} onRequestDelete={requestDelete} />
          ))}
        </ul>
      )}

      <DeletePersonaDialog
        persona={deleteTarget}
        pending={deleteMutation.isPending}
        error={deleteError}
        onConfirm={confirmDelete}
        onClose={closeDelete}
      />
    </section>
  );
}
