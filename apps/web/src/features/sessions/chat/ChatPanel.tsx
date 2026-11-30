import type { MacroValues, Session } from '@lcc/shared';

import { LOADING_MESSAGE } from '../../characters/messages';
import { MESSAGES_LOAD_FAILED_MESSAGE, NO_MESSAGES_MESSAGE, STREAM_LOST_MESSAGE } from '../messages';
import { Composer } from './Composer';
import { LoadError, MessageList } from './MessageList';
import { useChatController } from './useChatController';

// 대화 화면의 채팅 영역: 메시지 목록 + 입력창 + 알림 영역 (M1 I6b).
// 토큰마다 알리지 않고, 응답이 끝나거나 실패했을 때 polite 영역으로 한 번만 알린다.

export interface ChatPanelProps {
  readonly session: Session;
  readonly macroValues: MacroValues;
  readonly onGone: (message: string) => void;
}

export function ChatPanel({ session, macroValues, onGone }: ChatPanelProps) {
  const chat = useChatController({ session, onGone });
  const { messagesQuery, items } = chat;

  // 목록을 다시 읽는 중(전송·종료 뒤)에는 불러오지 않는다. 다시 읽기와 겹치면 한쪽이 취소되어 이전 페이지가 조용히 사라진다.
  const loadOlder = (): Promise<boolean> => {
    if (messagesQuery.isFetching) {
      return Promise.resolve(false);
    }
    return messagesQuery.fetchNextPage({ cancelRefetch: false }).then((result) => !result.isError);
  };

  if (items === undefined) {
    if (messagesQuery.error === null) {
      return <p className="m-0 text-muted-foreground">{LOADING_MESSAGE}</p>;
    }
    return (
      <LoadError
        message={MESSAGES_LOAD_FAILED_MESSAGE}
        retrying={messagesQuery.isFetching}
        onRetry={() => {
          void messagesQuery.refetch();
        }}
      />
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {items.length === 0 ? (
        <p className="m-0 text-muted-foreground">{NO_MESSAGES_MESSAGE}</p>
      ) : (
        <MessageList
          items={items}
          macroValues={macroValues}
          hasOlder={messagesQuery.hasNextPage}
          loadingOlder={messagesQuery.isFetchingNextPage}
          loadOlderBlocked={messagesQuery.isFetching && !messagesQuery.isFetchingNextPage}
          loadOlderFailed={messagesQuery.isFetchNextPageError}
          reachedStart={!messagesQuery.hasNextPage && (messagesQuery.data?.pages.length ?? 0) > 1}
          onLoadOlder={loadOlder}
          noticeMessageId={chat.noticeMessageId}
          modelNameFor={chat.modelNameFor}
        />
      )}
      {chat.streamLost ? (
        <p role="alert" className="m-0 rounded-md border border-status-warn-fg bg-status-warn-bg px-3 py-2 text-sm text-status-warn-fg">
          {STREAM_LOST_MESSAGE}
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="sr-only">
        {chat.announcement}
      </p>
      <Composer
        draft={chat.draft}
        onDraftChange={chat.setDraft}
        onSend={chat.send}
        sending={chat.sending}
        blockReason={chat.blockReason}
        modelNotInstalledHint={chat.modelNotInstalledHint}
        error={chat.composerError}
      />
    </div>
  );
}
