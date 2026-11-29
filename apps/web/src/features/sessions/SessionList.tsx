import { Link } from '@tanstack/react-router';

import { useSessionsQuery } from '../../api/sessions';
import type { SessionListParams } from '../../api/sessions';
import { EmptyState } from '../../components/EmptyState';
import { Button } from '../../components/ui/button';
import { LOADING_MESSAGE, RETRY_LABEL } from '../characters/messages';
import { formatDateTime, sessionDisplayTitle, sessionMacroValues, sessionPreviewText } from './display';
import { NO_SESSIONS_MESSAGE, SESSION_LIST_LOAD_FAILED_MESSAGE } from './messages';

interface SessionListProps {
  // 목록 조회 조건 (홈: limit 20, 캐릭터 상세: characterId)
  readonly params: SessionListParams;
  // 목록 이름 (섹션 제목 id)
  readonly labelledBy: string;
  // 항목마다 캐릭터 이름을 보여줄지 (홈은 true, 캐릭터 상세는 false)
  readonly showCharacter: boolean;
  // 다시 시도를 누를 때 호출 (홈의 상태 문구 지우기 등)
  readonly onRetry?: () => void;
}

// 대화 목록: 불러오는 중 / 오류 + 다시 시도 / 빈 상태 / 항목 목록
export function SessionList({ params, labelledBy, showCharacter, onRetry }: SessionListProps) {
  const { data, error, isFetching, refetch } = useSessionsQuery(params);

  if (data === undefined) {
    if (error === null) {
      return <p className="m-0 text-muted-foreground">{LOADING_MESSAGE}</p>;
    }
    return (
      <div
        role="alert"
        className="flex flex-col items-start gap-3 rounded-lg border border-status-down-fg bg-status-down-bg px-4 py-3 text-status-down-fg"
      >
        <p className="m-0 font-bold">{SESSION_LIST_LOAD_FAILED_MESSAGE}</p>
        <Button
          variant="outline"
          className="aria-disabled:cursor-progress aria-disabled:opacity-75"
          onClick={() => {
            onRetry?.();
            if (!isFetching) {
              void refetch();
            }
          }}
          aria-disabled={isFetching ? true : undefined}
          aria-busy={isFetching}
        >
          {RETRY_LABEL}
        </Button>
      </div>
    );
  }

  if (data.items.length === 0) {
    return <EmptyState title={NO_SESSIONS_MESSAGE} />;
  }

  return (
    <ul aria-labelledby={labelledBy} className="m-0 flex list-none flex-col gap-3 p-0">
      {data.items.map((session) => {
        const preview = sessionPreviewText(session.lastMessagePreview, sessionMacroValues(session));
        return (
          <li
            key={session.id}
            className="flex min-w-0 flex-col gap-1 rounded-lg border border-border bg-card p-4 text-card-foreground"
          >
            <p className="m-0 min-w-0 font-semibold [overflow-wrap:anywhere]">
              <Link
                to="/sessions/$id"
                params={{ id: session.id }}
                className="rounded-sm text-foreground underline-offset-4 hover:underline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                {sessionDisplayTitle(session.title, session.character.name, session.createdAt)}
              </Link>
            </p>
            <p className="m-0 flex min-w-0 flex-wrap gap-x-2 text-sm text-muted-foreground">
              {showCharacter ? <span className="min-w-0 [overflow-wrap:anywhere]">{session.character.name}</span> : null}
              <time dateTime={session.lastActiveAt}>{formatDateTime(session.lastActiveAt)}</time>
            </p>
            {preview === null ? null : (
              <p className="m-0 whitespace-pre-line text-sm text-muted-foreground [overflow-wrap:anywhere]">{preview}</p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
