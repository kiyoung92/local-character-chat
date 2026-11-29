import { Link } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';

import { useCharactersQuery } from '../../api/characters';
import { EmptyState } from '../../components/EmptyState';
import { Button, buttonVariants } from '../../components/ui/button';
import {
  CHARACTER_LIST_LOAD_FAILED_MESSAGE,
  CREATE_CHARACTER_LABEL,
  LOADING_MESSAGE,
  RETRY_LABEL,
} from '../characters/messages';
import { useFlashMessage } from '../characters/useFlashMessage';
import { SessionList } from '../sessions/SessionList';
import { CharacterGrid } from './CharacterGrid';

const CHARACTERS_TITLE_ID = 'home-characters-title';
const SESSIONS_TITLE_ID = 'home-sessions-title';
// 홈 "최근 대화"에 보여줄 최근 대화 수 (모든 캐릭터, last_active_at 내림차순)
export const HOME_RECENT_SESSIONS_LIMIT = 20;
const RECENT_SESSIONS_PARAMS = { limit: HOME_RECENT_SESSIONS_LIMIT } as const;

// 홈: 캐릭터 목록과 최근 대화
export function HomePage() {
  const { data, error, isFetching, refetch } = useCharactersQuery();
  const flash = useFlashMessage();
  const headingRef = useRef<HTMLHeadingElement>(null);

  // 삭제 뒤 도착하면 "캐릭터" 제목으로 포커스를 옮긴다 (상태 문구는 polite 영역이 읽는다)
  useEffect(() => {
    if (flash.key !== null) {
      headingRef.current?.focus();
    }
  }, [flash.key]);

  const items = data?.items ?? [];
  const createLink = (
    <Link to="/characters/new" className={buttonVariants()}>
      {CREATE_CHARACTER_LABEL}
    </Link>
  );

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby={CHARACTERS_TITLE_ID} className="flex min-w-0 flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2
            ref={headingRef}
            id={CHARACTERS_TITLE_ID}
            tabIndex={-1}
            className="m-0 text-2xl font-bold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            캐릭터
          </h2>
          {data !== undefined && items.length > 0 ? createLink : null}
        </div>

        <div role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {flash.message}
        </div>

        {data === undefined ? (
          error === null ? (
            <p className="m-0 text-muted-foreground">{LOADING_MESSAGE}</p>
          ) : (
            <div
              role="alert"
              className="flex flex-col items-start gap-3 rounded-lg border border-status-down-fg bg-status-down-bg px-4 py-3 text-status-down-fg"
            >
              <p className="m-0 font-bold">{CHARACTER_LIST_LOAD_FAILED_MESSAGE}</p>
              <Button
                variant="outline"
                className="aria-disabled:cursor-progress aria-disabled:opacity-75"
                onClick={() => {
                  flash.dismiss();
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
          )
        ) : items.length === 0 ? (
          <EmptyState
            title="아직 캐릭터가 없습니다"
            description="첫 캐릭터를 만들어 대화를 시작해 보세요."
            action={createLink}
          />
        ) : (
          <CharacterGrid items={items} labelledBy={CHARACTERS_TITLE_ID} />
        )}
      </section>
      <section aria-labelledby={SESSIONS_TITLE_ID} className="flex min-w-0 flex-col gap-3">
        <h2 id={SESSIONS_TITLE_ID} className="m-0 text-2xl font-bold">
          최근 대화
        </h2>
        <SessionList
          params={RECENT_SESSIONS_PARAMS}
          labelledBy={SESSIONS_TITLE_ID}
          showCharacter
          onRetry={flash.dismiss}
        />
      </section>
    </div>
  );
}
