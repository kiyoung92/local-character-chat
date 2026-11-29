import type { Character, CharacterId } from '@lcc/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';

import { isNotFoundError, removeCharacterDetail, useCharacterQuery, useDeleteCharacter } from '../../api/characters';
import { Button, buttonVariants } from '../../components/ui/button';
import { NewSessionDialog } from '../sessions/NewSessionDialog';
import { SessionList } from '../sessions/SessionList';
import { NEW_SESSION_LABEL } from '../sessions/messages';
import { CharacterLoadError } from './CharacterLoadError';
import { CharacterNotFound } from './CharacterNotFound';
import { DeleteCharacterDialog } from './DeleteCharacterDialog';
import { CHARACTER_LANG_LABELS, FIELD_LABELS } from './labels';
import { ALREADY_DELETED_STATUS, DELETE_FAILED_MESSAGE, LOADING_MESSAGE, deletedStatus, excerpt } from './messages';
import { useFlashMessage } from './useFlashMessage';

const GREETING_PREVIEW_LENGTH = 200;

const SESSIONS_TITLE_ID = 'character-sessions-title';

const dateTimeFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

interface CharacterDetailPageProps {
  readonly characterId: CharacterId;
}

// 캐릭터 상세: API 404면 컴포넌트 안에서 "캐릭터를 찾을 수 없습니다"를 보여준다
export function CharacterDetailPage({ characterId }: CharacterDetailPageProps) {
  const { data, error, isFetching, refetch } = useCharacterQuery(characterId);

  if (isNotFoundError(error)) {
    return <CharacterNotFound />;
  }
  if (data === undefined) {
    if (error === null) {
      return <p className="m-0 text-muted-foreground">{LOADING_MESSAGE}</p>;
    }
    return (
      <CharacterLoadError
        retrying={isFetching}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }
  return <CharacterDetail character={data} />;
}

interface CharacterDetailProps {
  readonly character: Character;
}

function CharacterDetail({ character }: CharacterDetailProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const deleteMutation = useDeleteCharacter();
  const flash = useFlashMessage();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>(undefined);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const version = character.currentVersion;

  // 저장 뒤 도착하면 제목으로 포커스를 옮긴다 (상태 문구는 polite 영역이 읽는다)
  useEffect(() => {
    if (flash.key !== null) {
      headingRef.current?.focus();
    }
  }, [flash.key]);

  const leaveAfterDelete = (message: string) => {
    void navigate({ to: '/', state: { flash: message } }).then(() => {
      removeCharacterDetail(queryClient, character.id);
    });
  };

  const openDelete = () => {
    flash.dismiss();
    setDeleteError(undefined);
    setDeleteOpen(true);
  };

  const closeDelete = () => {
    if (deleteMutation.isPending) {
      return;
    }
    setDeleteOpen(false);
    setDeleteError(undefined);
  };

  const confirmDelete = () => {
    if (deleteMutation.isPending) {
      return;
    }
    setDeleteError(undefined);
    deleteMutation.mutate(character.id, {
      onSuccess: () => {
        leaveAfterDelete(deletedStatus(character.name));
      },
      onError: (failure) => {
        // 다른 곳에서 이미 삭제된 경우: 홈으로 보내고 알린다
        if (isNotFoundError(failure)) {
          leaveAfterDelete(ALREADY_DELETED_STATUS);
          return;
        }
        setDeleteError(DELETE_FAILED_MESSAGE);
      },
    });
  };

  const openNewSession = () => {
    flash.dismiss();
    setNewSessionOpen(true);
  };

  const description = version.description;
  const greeting = excerpt(version.greeting, GREETING_PREVIEW_LENGTH);

  return (
    <section aria-labelledby="character-detail-title" className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h2
          ref={headingRef}
          id="character-detail-title"
          tabIndex={-1}
          className="m-0 min-w-0 text-2xl font-bold [overflow-wrap:anywhere] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {character.name}
        </h2>
        <p className="m-0 text-sm text-muted-foreground">
          {`버전 ${String(version.versionNo)} · `}
          <time dateTime={version.createdAt}>{dateTimeFormat.format(new Date(version.createdAt))}</time>
        </p>
      </div>

      <div role="status" aria-live="polite" className="text-sm text-muted-foreground">
        {flash.message}
      </div>

      <dl className="m-0 flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground sm:p-6">
        <div className="flex min-w-0 flex-col gap-1">
          <dt className="font-medium">{FIELD_LABELS.lang}</dt>
          <dd className="m-0" lang={version.lang}>
            {CHARACTER_LANG_LABELS[version.lang]}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <dt className="font-medium">{FIELD_LABELS.description}</dt>
          <dd className="m-0 whitespace-pre-line [overflow-wrap:anywhere]">
            {description === '' ? <span className="text-muted-foreground">설명이 없습니다.</span> : description}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <dt className="font-medium">{FIELD_LABELS.greeting}</dt>
          <dd className="m-0 whitespace-pre-line [overflow-wrap:anywhere]">
            {greeting === '' ? <span className="text-muted-foreground">첫 인사가 없습니다.</span> : greeting}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <dt className="font-medium">목록</dt>
          <dd className="m-0">
            {`${FIELD_LABELS.alternateGreetings} ${String(version.alternateGreetings.length)}개 · ${FIELD_LABELS.exampleDialogs} ${String(version.exampleDialogs.length)}개`}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <dt className="font-medium">대화</dt>
          <dd className="m-0">{`대화 ${String(character.sessionCount)}개`}</dd>
        </div>
      </dl>

      <div className="flex flex-wrap gap-2">
        <Button onClick={openNewSession}>{NEW_SESSION_LABEL}</Button>
        <Link to="/characters/$id/edit" params={{ id: character.id }} className={buttonVariants({ variant: 'outline' })}>
          캐릭터 편집
        </Link>
        <Button variant="destructive" onClick={openDelete}>
          캐릭터 삭제
        </Button>
      </div>

      <section aria-labelledby={SESSIONS_TITLE_ID} className="flex min-w-0 flex-col gap-3">
        <h3 id={SESSIONS_TITLE_ID} className="m-0 text-xl font-bold">
          이 캐릭터와의 대화
        </h3>
        <SessionList params={{ characterId: character.id }} labelledBy={SESSIONS_TITLE_ID} showCharacter={false} />
      </section>

      <NewSessionDialog
        open={newSessionOpen}
        character={character}
        onClose={() => {
          setNewSessionOpen(false);
        }}
      />

      <DeleteCharacterDialog
        open={deleteOpen}
        character={character}
        pending={deleteMutation.isPending}
        error={deleteError}
        onConfirm={confirmDelete}
        onClose={closeDelete}
      />
    </section>
  );
}
