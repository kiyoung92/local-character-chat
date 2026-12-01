import { useId, useRef } from 'react';
import type { KeyboardEvent, SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Textarea } from '../../../components/ui/textarea';
import { COMPOSER_LABEL, EMPTY_MESSAGE_REASON, SEND_LABEL, WAIT_FOR_RESPONSE_REASON } from '../messages';
import { isCoarsePointer, legacyKeyCode, shouldSubmit } from './composer-keys';
import type { SendBlockReason } from './useChatController';

// 메시지 입력창 (AC22/AC25/AC33/AC34).
// - 보내기 버튼은 disabled 대신 aria-disabled를 써서 포커스를 받을 수 있게 하고, 막힌 이유를 aria-describedby로 연결한다
// - 응답 생성 중에도 입력창은 편집할 수 있다 (보내기만 막힌다)
// - 오류는 role="alert"로 알리고 입력창에 aria-describedby로 연결한다

export interface ComposerProps {
  readonly draft: string;
  readonly onDraftChange: (value: string) => void;
  // 보내기 시도. 받아들여졌으면 true
  readonly onSend: () => Promise<boolean>;
  readonly sending: boolean;
  readonly blockReason: SendBlockReason | undefined;
  readonly modelNotInstalledHint: string | undefined;
  readonly error: string | undefined;
}

const PENDING_CLASS = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-75 aria-busy:cursor-progress';

export function Composer({ draft, onDraftChange, onSend, sending, blockReason, modelNotInstalledHint, error }: ComposerProps) {
  const baseId = useId();
  const textareaId = `${baseId}-message`;
  const reasonId = `${baseId}-reason`;
  const errorId = `${baseId}-error`;
  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const disabled = sending || blockReason !== undefined;

  const reasonText =
    blockReason === 'model-not-installed'
      ? modelNotInstalledHint
      : blockReason === 'generating'
        ? WAIT_FOR_RESPONSE_REASON
        : blockReason === 'empty'
          ? EMPTY_MESSAGE_REASON
          : undefined;
  const buttonDescribedBy = [...(reasonText === undefined ? [] : [reasonId]), ...(error === undefined ? [] : [errorId])].join(' ');

  const submit = async (): Promise<void> => {
    if (disabled) {
      return;
    }
    const accepted = await onSend();
    // 버튼으로 보냈으면 입력창으로 포커스를 돌려 이어서 쓸 수 있게 한다
    if (accepted && formRef.current?.contains(document.activeElement) === true) {
      textareaRef.current?.focus();
    }
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement, SubmitEvent>) => {
    event.preventDefault();
    void submit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { key, shiftKey, nativeEvent } = event;
    if (shouldSubmit({ key, shiftKey, isComposing: nativeEvent.isComposing, keyCode: legacyKeyCode(nativeEvent) }, isCoarsePointer())) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={handleSubmit}
      className="sticky bottom-0 flex min-w-0 flex-col gap-2 border-t border-border bg-background pt-3 pb-4"
    >
      <label htmlFor={textareaId} className="font-medium">
        {COMPOSER_LABEL}
      </label>
      <Textarea
        ref={textareaRef}
        id={textareaId}
        value={draft}
        rows={3}
        onChange={(event) => {
          onDraftChange(event.target.value);
        }}
        onKeyDown={handleKeyDown}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : errorId}
        className="min-h-20"
      />
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        {reasonText === undefined ? (
          <span />
        ) : (
          <p
            id={reasonId}
            className={
              blockReason === 'empty' ? 'sr-only' : 'm-0 min-w-0 flex-1 basis-48 text-sm text-muted-foreground [overflow-wrap:anywhere]'
            }
          >
            {reasonText}
          </p>
        )}
        <Button
          type="submit"
          className={PENDING_CLASS}
          aria-disabled={disabled ? true : undefined}
          aria-busy={sending}
          aria-describedby={buttonDescribedBy === '' ? undefined : buttonDescribedBy}
        >
          {SEND_LABEL}
        </Button>
      </div>
      {error === undefined ? null : (
        <p id={errorId} role="alert" className="m-0 text-sm text-destructive-text [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
    </form>
  );
}
