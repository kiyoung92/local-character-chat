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
import { CharacterGrid } from './CharacterGrid';

const CHARACTERS_TITLE_ID = 'home-characters-title';

// 홈: 캐릭터 목록과 최근 대화 (최근 대화는 대화 기능(I4) 전까지 빈 상태만 보여준다)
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
      <section aria-labelledby="home-sessions-title" className="flex flex-col gap-3">
        <h2 id="home-sessions-title" className="m-0 text-2xl font-bold">
          최근 대화
        </h2>
        <EmptyState title="아직 대화가 없습니다." />
      </section>
    </div>
  );
}
