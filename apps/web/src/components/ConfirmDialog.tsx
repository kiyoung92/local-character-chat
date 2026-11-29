import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode, SyntheticEvent } from 'react';

import { Button } from './ui/button';

// 요청 중(aria-disabled) 버튼의 모양
const PENDING_CLASS = 'aria-disabled:cursor-progress aria-disabled:opacity-75';

interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  // 확인 내용 (aria-describedby로 연결된다)
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  // 요청 중에는 두 버튼과 Esc 닫기를 막는다 (버튼은 포커스를 잃지 않도록 disabled 대신 aria-disabled로 막는다)
  readonly pending?: boolean;
  // 실패 시 대화상자 안에 보여줄 오류 문구
  readonly error?: string | undefined;
  readonly onConfirm: () => void;
  // 취소 버튼, Esc, 브라우저가 닫은 경우 모두 호출된다. 실제로 닫는 것은 open을 false로 바꾸는 쪽이다.
  readonly onClose: () => void;
}

// 파괴적 동작 확인용 모달 (네이티브 <dialog>). 열릴 때 "취소"에 포커스를 두고, 닫히면 열기 전 포커스로 돌아간다.
// 다른 곳으로 포커스를 옮기려면 닫은 뒤 부모가 직접 focus()를 호출한다 (자식 effect가 먼저 실행된다).
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = '취소',
  pending = false,
  error,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // 열기 직전에 포커스가 있던 요소
  const triggerRef = useRef<Element | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  // 브라우저가 <dialog>를 직접 닫을 때마다 증가시켜, open이 여전히 true면 effect가 다시 열도록 한다
  const [nativeCloseCount, setNativeCloseCount] = useState(0);

  // DOM의 dialog.open을 항상 open prop에 맞춘다 (open 변경 또는 브라우저의 직접 닫기 뒤에 실행)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        // 다시 여는 경우에는 처음 연 시점의 포커스 복귀 대상을 유지한다
        triggerRef.current ??= document.activeElement;
        dialog.showModal();
      }
      cancelRef.current?.focus();
      return;
    }
    if (dialog.open) {
      dialog.close();
    }
    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (trigger instanceof HTMLElement && trigger.isConnected) {
      trigger.focus();
    }
  }, [open, nativeCloseCount]);

  // 요청 중에는 반복 클릭을 무시한다
  const handleConfirm = () => {
    if (!pending) {
      onConfirm();
    }
  };

  const handleCancelClick = () => {
    if (!pending) {
      onClose();
    }
  };

  // Esc: 요청 중이면 무시하고, 아니면 부모에게 닫기를 요청한다
  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    if (!pending) {
      onClose();
    }
  };

  // 브라우저가 직접 닫은 경우(preventDefault가 무시된 Esc 등) 상태를 맞춘다.
  // 요청 중이거나 부모가 닫기를 무시해 open이 true로 남으면 다음 effect에서 다시 연다.
  const handleClose = () => {
    if (!open) {
      return;
    }
    if (!pending) {
      onClose();
    }
    setNativeCloseCount((count) => count + 1);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={handleCancel}
      onClose={handleClose}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-border bg-card p-0 text-card-foreground backdrop:bg-black/50"
    >
      {open ? (
        <div className="flex flex-col gap-4 p-6">
          <h2 id={titleId} className="m-0 text-lg font-semibold">
            {title}
          </h2>
          <div id={descriptionId} className="flex flex-col gap-2">
            {description}
          </div>
          {error === undefined ? null : (
            <p role="alert" className="m-0 rounded-md border border-status-down-fg bg-status-down-bg px-3 py-2 text-status-down-fg">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              ref={cancelRef}
              variant="outline"
              className={PENDING_CLASS}
              onClick={handleCancelClick}
              aria-disabled={pending ? true : undefined}
            >
              {cancelLabel}
            </Button>
            <Button
              variant="destructive"
              className={PENDING_CLASS}
              onClick={handleConfirm}
              aria-disabled={pending ? true : undefined}
              aria-busy={pending}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
