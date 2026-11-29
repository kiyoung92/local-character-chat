import type { Character } from '@lcc/shared';

import { ConfirmDialog } from '../../components/ConfirmDialog';

interface DeleteCharacterDialogProps {
  readonly open: boolean;
  readonly character: Character;
  readonly pending: boolean;
  readonly error: string | undefined;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}

// 캐릭터 삭제 확인. 함께 숨겨지는 대화 수를 알린다.
export function DeleteCharacterDialog({ open, character, pending, error, onConfirm, onClose }: DeleteCharacterDialogProps) {
  return (
    <ConfirmDialog
      open={open}
      title="캐릭터 삭제"
      description={
        <>
          <p className="m-0 [overflow-wrap:anywhere]">{`‘${character.name}’ 캐릭터를 삭제할까요?`}</p>
          <p className="m-0 text-sm text-muted-foreground">
            {character.sessionCount > 0
              ? `이 캐릭터와의 대화 ${String(character.sessionCount)}개도 함께 숨겨집니다.`
              : '이 캐릭터와의 대화는 없습니다.'}
          </p>
          <p className="m-0 text-sm text-muted-foreground">되돌릴 수 없습니다.</p>
        </>
      }
      confirmLabel="삭제"
      pending={pending}
      error={error}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  );
}
