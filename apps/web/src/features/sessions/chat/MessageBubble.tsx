import { assertNever, generationErrorMessage, substituteMacros } from '@lcc/shared';
import type { MacroValues, SessionMessage } from '@lcc/shared';

import {
  BLOCKED_PLACEHOLDER,
  CANCELLED_EMPTY_MESSAGE,
  CANCELLED_LABEL,
  CONTEXT_TRUNCATED_NOTICE,
  FAILED_LABEL,
  GENERATING_PLACEHOLDER,
  LENGTH_LIMIT_NOTE,
} from '../messages';

// 메시지 하나 (말풍선). 본문은 표시 시점에 매크로를 치환한 평문이며 줄바꿈을 유지한다 (HTML로 해석하지 않는다).
// 상태별 표시 (AC35):
// - complete: 본문 (+ finishReason 'length'면 짧은 안내)
// - streaming: aria-busy, 첫 토큰 전에는 "응답을 생성하는 중…"
// - failed: "응답 실패" + 실패 코드별 안내 + 부분 내용 (색만으로 구분하지 않는다)
// - cancelled: 내용이 있으면 "중단됨" + 내용, 없으면 "응답이 중단되었습니다" (D2)
// - blocked: 중립 안내만 (내용은 보이지 않는다)

export interface MessageBubbleProps {
  readonly message: SessionMessage;
  readonly speaker: string;
  readonly macroValues: MacroValues;
  // 실패 안내에 넣을 모델 태그 (모르면 null → "이 대화의 모델")
  readonly modelName: string | null;
  // D13 제외 안내를 이 응답 옆에 보일지 (DQ5: 이 탭에서 보낸 그 응답에만)
  readonly showTruncatedNotice: boolean;
}

const BUBBLE_FOCUS_CLASS =
  'flex min-w-0 max-w-full flex-col gap-1 rounded-lg border border-border p-4 sm:max-w-[85%] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring';
const BODY_CLASS = 'm-0 whitespace-pre-wrap [overflow-wrap:anywhere]';
const NOTE_CLASS = 'm-0 text-sm text-muted-foreground';

function MessageBody({ message, macroValues, modelName }: Omit<MessageBubbleProps, 'speaker' | 'showTruncatedNotice'>) {
  const text = substituteMacros(message.content, macroValues);
  switch (message.status) {
    case 'complete':
      return (
        <>
          <p className={BODY_CLASS}>{text}</p>
          {message.finishReason === 'length' ? <p className={NOTE_CLASS}>{LENGTH_LIMIT_NOTE}</p> : null}
        </>
      );
    case 'streaming':
      return text === '' ? <p className={NOTE_CLASS}>{GENERATING_PLACEHOLDER}</p> : <p className={BODY_CLASS}>{text}</p>;
    case 'failed':
      return (
        <>
          <p className="m-0 text-sm font-semibold text-destructive-text">{FAILED_LABEL}</p>
          <p className="m-0 text-sm [overflow-wrap:anywhere]">{generationErrorMessage(message.errorCode ?? 'internal', modelName)}</p>
          {text === '' ? null : <p className={BODY_CLASS}>{text}</p>}
        </>
      );
    case 'cancelled':
      return text === '' ? (
        <p className={NOTE_CLASS}>{CANCELLED_EMPTY_MESSAGE}</p>
      ) : (
        <>
          <p className="m-0 text-sm font-semibold text-muted-foreground">{CANCELLED_LABEL}</p>
          <p className={BODY_CLASS}>{text}</p>
        </>
      );
    case 'blocked':
      return <p className={NOTE_CLASS}>{BLOCKED_PLACEHOLDER}</p>;
    default:
      return assertNever(message.status);
  }
}

export function MessageBubble({ message, speaker, macroValues, modelName, showTruncatedNotice }: MessageBubbleProps) {
  return (
    <li
      data-message-id={message.id}
      data-status={message.status}
      aria-busy={message.status === 'streaming' ? true : undefined}
      // 이전 메시지를 불러온 뒤 포커스를 옮길 수 있게 한다 (Tab 순서에는 넣지 않는다)
      tabIndex={-1}
      className={
        message.role === 'assistant'
          ? `${BUBBLE_FOCUS_CLASS} self-start bg-card text-card-foreground`
          : `${BUBBLE_FOCUS_CLASS} self-end bg-muted`
      }
    >
      <p className="m-0 text-sm font-semibold [overflow-wrap:anywhere]">{speaker}</p>
      <MessageBody message={message} macroValues={macroValues} modelName={modelName} />
      {showTruncatedNotice ? (
        <p role="status" className={NOTE_CLASS}>
          {CONTEXT_TRUNCATED_NOTICE}
        </p>
      ) : null}
    </li>
  );
}
