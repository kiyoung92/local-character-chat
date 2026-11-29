import type { Persona } from '@lcc/shared';

import { ConfirmDialog } from '../../../components/ConfirmDialog';

interface DeletePersonaDialogProps {
  // 삭제할 페르소나. null이면 닫혀 있다.
  readonly persona: Persona | null;
  readonly pending: boolean;
  readonly error: string | undefined;
  readonly onConfirm: (persona: Persona) => void;
  readonly onClose: () => void;
}

// 페르소나 삭제 확인. 이 페르소나를 쓰는 대화 수를 함께 알린다 (대화는 페르소나 없이 남는다).
export function DeletePersonaDialog({ persona, pending, error, onConfirm, onClose }: DeletePersonaDialogProps) {
  return (
    <ConfirmDialog
      open={persona !== null}
      title="페르소나 삭제"
      description={
        persona === null ? null : (
          <>
            <p className="m-0 break-all">{`‘${persona.name}’ 페르소나를 삭제할까요?`}</p>
            <p className="m-0 text-sm text-muted-foreground">
              {persona.sessionCount > 0
                ? `이 페르소나를 쓰는 대화 ${String(persona.sessionCount)}개는 페르소나 없이 계속됩니다`
                : '이 페르소나를 쓰는 대화는 없습니다.'}
            </p>
          </>
        )
      }
      confirmLabel="삭제"
      pending={pending}
      error={error}
      onConfirm={() => {
        if (persona !== null) {
          onConfirm(persona);
        }
      }}
      onClose={onClose}
    />
  );
}
