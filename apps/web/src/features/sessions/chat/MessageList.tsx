import type { MacroValues, MessageId, SessionMessage } from '@lcc/shared';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { MouseEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { RETRY_LABEL } from '../../characters/messages';
import { CONVERSATION_START_MESSAGE, LOAD_OLDER_FAILED_MESSAGE, LOAD_OLDER_LABEL, MESSAGE_LIST_LABEL } from '../messages';
import { MessageBubble } from './MessageBubble';

// 메시지 목록 (창 전체 스크롤, 입력창은 화면 아래에 붙는다).
// - "이전 메시지 더 보기"로 오래된 페이지를 위에 더하고, 보던 위치를 유지한다 (DQ3-A, AC31)
// - 새 내용이 생기면 사용자가 맨 아래에 있을 때만 맨 아래로 따라간다 (AC32)

const PENDING_CLASS = 'aria-disabled:cursor-progress aria-disabled:opacity-75';

// 맨 아래로 보는 여유 (px)
export const AT_BOTTOM_THRESHOLD_PX = 48;

function scrollHeight(): number {
  return document.documentElement.scrollHeight;
}

export function isAtBottom(): boolean {
  return window.innerHeight + window.scrollY >= scrollHeight() - AT_BOTTOM_THRESHOLD_PX;
}

interface LoadErrorProps {
  readonly message: string;
  readonly retrying: boolean;
  readonly onRetry: () => void;
}

// 불러오기 실패 + 다시 시도 (대화 화면 공용)
export function LoadError({ message, retrying, onRetry }: LoadErrorProps) {
  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-lg border border-status-down-fg bg-status-down-bg px-4 py-3 text-status-down-fg"
    >
      <p className="m-0 font-bold">{message}</p>
      <Button
        variant="outline"
        className={PENDING_CLASS}
        onClick={() => {
          if (!retrying) {
            onRetry();
          }
        }}
        aria-disabled={retrying ? true : undefined}
        aria-busy={retrying}
      >
        {RETRY_LABEL}
      </Button>
    </div>
  );
}

export interface MessageListProps {
  readonly items: readonly SessionMessage[];
  readonly macroValues: MacroValues;
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  // 목록 전체를 다시 읽는 중이라 지금은 이전 페이지를 불러올 수 없다 (다시 읽기가 불러오기를 취소하지 않게 한다)
  readonly loadOlderBlocked: boolean;
  readonly loadOlderFailed: boolean;
  // 이전 페이지를 불러와 처음(루트)까지 다 읽었다 (버튼 대신 "대화의 처음입니다"를 보인다)
  readonly reachedStart: boolean;
  // 이전 페이지 불러오기. 성공하면 true
  readonly onLoadOlder: () => Promise<boolean>;
  readonly noticeMessageId: MessageId | null;
  readonly modelNameFor: (modelProfileId: SessionMessage['modelProfileId']) => string | null;
}

function speakerName(message: SessionMessage, macroValues: MacroValues): string {
  return message.role === 'assistant' ? macroValues.char : macroValues.user;
}

export function MessageList({
  items,
  macroValues,
  hasOlder,
  loadingOlder,
  loadOlderBlocked,
  loadOlderFailed,
  reachedStart,
  onLoadOlder,
  noticeMessageId,
  modelNameFor,
}: MessageListProps) {
  // 사용자가 맨 아래에 있는지 (스크롤할 때마다 갱신, 처음에는 맨 아래로 본다)
  const atBottomRef = useRef(true);
  // 이전 페이지를 불러오기 전의 "문서 끝에서 화면 위까지 거리". 불러온 뒤 같은 거리로 되돌린다
  const anchorRef = useRef<number | null>(null);
  // "이전 메시지 더 보기"에 포커스가 있었는지 (마지막 페이지를 불러와 버튼이 사라지면 포커스를 옮긴다)
  const loadOlderHadFocusRef = useRef(false);
  const listRef = useRef<HTMLOListElement>(null);

  const first = items[0];
  const last = items.at(-1);
  const firstId = first?.id;
  // 맨 아래 따라가기 기준: 마지막 항목과 그 내용 길이·상태가 바뀔 때 (토큰마다 포함)
  const tailKey = last === undefined ? '' : `${last.id}:${last.status}:${String(last.content.length)}:${String(items.length)}`;

  useEffect(() => {
    const update = (): void => {
      atBottomRef.current = isAtBottom();
    };
    window.addEventListener('scroll', update, { passive: true });
    return () => {
      window.removeEventListener('scroll', update);
    };
  }, []);

  // 위에 오래된 페이지가 더해지면 보던 위치를 되돌린다.
  // 버튼이 사라져 포커스가 body로 떨어졌으면 새로 불러온 가장 오래된 메시지로 옮긴다 (화면은 움직이지 않는다)
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (anchor === null) {
      return;
    }
    anchorRef.current = null;
    window.scrollTo(0, scrollHeight() - anchor);
    const hadFocus = loadOlderHadFocusRef.current;
    loadOlderHadFocusRef.current = false;
    if (hadFocus && (document.activeElement === null || document.activeElement === document.body)) {
      listRef.current?.querySelector<HTMLElement>('li')?.focus({ preventScroll: true });
    }
  }, [firstId]);

  // 다음 페이지 불러오기가 끝나면(성공·실패·취소 모두) 기준점을 버린다.
  // 성공이면 같은 커밋에서 위의 [firstId] 효과가 먼저 실행되어 위치를 되돌린 뒤다.
  useLayoutEffect(() => {
    if (!loadingOlder) {
      anchorRef.current = null;
      loadOlderHadFocusRef.current = false;
    }
  }, [loadingOlder]);

  // 새 내용: 맨 아래에 있었을 때만 따라간다
  useLayoutEffect(() => {
    if (anchorRef.current !== null || !atBottomRef.current) {
      return;
    }
    window.scrollTo(0, scrollHeight());
  }, [tailKey]);

  const loadOlder = (event: MouseEvent<HTMLButtonElement>): void => {
    if (loadingOlder || loadOlderBlocked) {
      return;
    }
    loadOlderHadFocusRef.current = document.activeElement === event.currentTarget;
    anchorRef.current = scrollHeight() - window.scrollY;
    atBottomRef.current = false;
    void onLoadOlder().then((ok) => {
      // 불러오지 않았거나 실패하면 기준점을 버린다 (성공하면 첫 항목이 바뀐 뒤의 레이아웃 효과가 되돌리고 버린다)
      if (!ok) {
        anchorRef.current = null;
        loadOlderHadFocusRef.current = false;
      }
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {hasOlder ? (
        <div className="flex min-w-0 flex-col items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className={PENDING_CLASS}
            onClick={loadOlder}
            aria-disabled={loadingOlder || loadOlderBlocked ? true : undefined}
            aria-busy={loadingOlder}
          >
            {LOAD_OLDER_LABEL}
          </Button>
          {loadOlderFailed ? (
            <p role="alert" className="m-0 text-sm text-destructive-text">
              {LOAD_OLDER_FAILED_MESSAGE}
            </p>
          ) : null}
        </div>
      ) : reachedStart ? (
        <p className="m-0 text-center text-sm text-muted-foreground">{CONVERSATION_START_MESSAGE}</p>
      ) : null}
      <ol ref={listRef} aria-label={MESSAGE_LIST_LABEL} className="m-0 flex list-none flex-col gap-3 p-0">
        {items.map((message) => (
          <MessageBubble
            key={message.id}
            message={message}
            speaker={speakerName(message, macroValues)}
            macroValues={macroValues}
            modelName={modelNameFor(message.modelProfileId)}
            showTruncatedNotice={message.id === noticeMessageId}
          />
        ))}
      </ol>
    </div>
  );
}
