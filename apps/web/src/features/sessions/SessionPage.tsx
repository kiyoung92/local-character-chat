import { SessionTitleSchema, substituteMacros } from '@lcc/shared';
import type { MacroValues, Session, SessionId, SessionMessage } from '@lcc/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, SyntheticEvent } from 'react';

import { isNotFoundError } from '../../api/characters';
import { modelsQueryKey, useModelsQuery } from '../../api/models';
import {
  removeSessionDetail,
  useDeleteSession,
  useSessionMessagesQuery,
  useSessionQuery,
  useUpdateSession,
} from '../../api/sessions';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Select } from '../../components/ui/select';
import { pathErrorsFromApi } from '../../lib/field-errors';
import { DELETE_FAILED_MESSAGE, LOADING_MESSAGE, RETRY_LABEL } from '../characters/messages';
import { isModelSelectable, modelOptionLabel, selectableChatModels, sessionDisplayTitle, sessionMacroValues } from './display';
import {
  CANCEL_LABEL,
  CHARACTER_META_LABEL,
  DELETE_CONFIRM_LABEL,
  DELETE_SESSION_LABEL,
  EDIT_TITLE_LABEL,
  IRREVERSIBLE_MESSAGE,
  MESSAGES_LOAD_FAILED_MESSAGE,
  MODEL_CHANGE_FAILED_MESSAGE,
  MODEL_LABEL,
  MODEL_LIST_LOAD_FAILED_MESSAGE,
  NO_MESSAGES_MESSAGE,
  NO_PERSONA_LABEL,
  OLLAMA_DOWN_WARNING,
  PERSONA_META_LABEL,
  SAVE_LABEL,
  SAVING_LABEL,
  SENDING_UNSUPPORTED_NOTE,
  SESSION_ALREADY_DELETED_STATUS,
  SESSION_LOAD_FAILED_MESSAGE,
  TITLE_INPUT_LABEL,
  TITLE_SAVE_FAILED_MESSAGE,
  UNINSTALLED_MODEL_HINT,
  deleteSessionQuestion,
  modelChangedStatus,
  sessionDeletedStatus,
  unknownModelLabel,
} from './messages';
import { SessionNotFound } from './SessionNotFound';

const PENDING_CLASS = 'aria-disabled:cursor-progress aria-disabled:opacity-75';
const ALERT_CLASS = 'm-0 rounded-md border border-status-down-fg bg-status-down-bg px-3 py-2 text-status-down-fg';

interface SessionPageProps {
  readonly sessionId: SessionId;
}

interface LoadErrorProps {
  readonly message: string;
  readonly retrying: boolean;
  readonly onRetry: () => void;
}

function LoadError({ message, retrying, onRetry }: LoadErrorProps) {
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

// 대화 화면: API 404면 컴포넌트 안에서 "대화를 찾을 수 없습니다"를 보여준다
export function SessionPage({ sessionId }: SessionPageProps) {
  const { data, error, isFetching, refetch } = useSessionQuery(sessionId);

  if (isNotFoundError(error)) {
    return <SessionNotFound />;
  }
  if (data === undefined) {
    if (error === null) {
      return <p className="m-0 text-muted-foreground">{LOADING_MESSAGE}</p>;
    }
    return (
      <LoadError
        message={SESSION_LOAD_FAILED_MESSAGE}
        retrying={isFetching}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }
  return <SessionView session={data} />;
}

interface SessionViewProps {
  readonly session: Session;
}

// 대화가 이미 삭제되었으면(PATCH/DELETE 404) 홈으로 보내고 상태 문구로 알린다
function useLeaveSession(sessionId: SessionId) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return (message: string) => {
    void navigate({ to: '/', state: { flash: message } }).then(() => {
      removeSessionDetail(queryClient, sessionId);
    });
  };
}

function SessionView({ session }: SessionViewProps) {
  const displayTitle = sessionDisplayTitle(session.title, session.character.name, session.createdAt);
  const macroValues = sessionMacroValues(session);
  const leave = useLeaveSession(session.id);

  return (
    <section aria-labelledby="session-title" className="flex min-w-0 flex-col gap-4">
      <SessionTitle session={session} displayTitle={displayTitle} onGone={leave} />

      <dl className="m-0 flex min-w-0 flex-wrap gap-x-6 gap-y-2 text-sm">
        <div className="flex min-w-0 gap-2">
          <dt className="font-medium">{CHARACTER_META_LABEL}</dt>
          <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">
            <Link
              to="/characters/$id"
              params={{ id: session.character.id }}
              className="rounded-sm text-foreground underline underline-offset-4 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {session.character.name}
            </Link>
          </dd>
        </div>
        <div className="flex min-w-0 gap-2">
          <dt className="font-medium">{PERSONA_META_LABEL}</dt>
          <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">
            {session.persona === null ? (
              <span className="text-muted-foreground">{NO_PERSONA_LABEL}</span>
            ) : (
              session.persona.name
            )}
          </dd>
        </div>
      </dl>

      <div className="flex min-w-0 flex-wrap items-end justify-between gap-3">
        <ModelPicker session={session} onGone={leave} />
        <DeleteSession session={session} displayTitle={displayTitle} onGone={leave} />
      </div>

      <MessageList session={session} macroValues={macroValues} />

      <p className="m-0 text-sm text-muted-foreground">{SENDING_UNSUPPORTED_NOTE}</p>
    </section>
  );
}

// --- 제목 ---

interface SessionTitleProps {
  readonly session: Session;
  readonly displayTitle: string;
  readonly onGone: (message: string) => void;
}

// 표시 제목 + 인라인 수정 (Enter/저장, Esc/취소). 빈 제목은 기본 제목을 뜻한다.
function SessionTitle({ session, displayTitle, onGone }: SessionTitleProps) {
  const updateMutation = useUpdateSession();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  // 편집을 마친 뒤 "제목 수정" 버튼으로 포커스를 돌려야 하는지
  const returnFocusRef = useRef(false);
  const savingRef = useRef(false);
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const errorId = `${baseId}-error`;
  const pending = updateMutation.isPending;

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      return;
    }
    if (returnFocusRef.current) {
      returnFocusRef.current = false;
      editButtonRef.current?.focus();
    }
  }, [editing]);

  const startEditing = () => {
    setDraft(session.title);
    setFieldError(undefined);
    setEditing(true);
  };

  const finishEditing = () => {
    returnFocusRef.current = true;
    setFieldError(undefined);
    setEditing(false);
  };

  const showError = (message: string) => {
    setFieldError(message);
    inputRef.current?.focus();
  };

  const cancel = () => {
    if (!pending && !savingRef.current) {
      finishEditing();
    }
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement, SubmitEvent>) => {
    event.preventDefault();
    if (pending || savingRef.current) {
      return;
    }
    const parsed = SessionTitleSchema.safeParse(draft);
    if (!parsed.success) {
      showError(parsed.error.issues[0]?.message ?? TITLE_SAVE_FAILED_MESSAGE);
      return;
    }
    // 바뀐 것이 없으면 요청하지 않고 닫는다
    if (parsed.data === session.title) {
      finishEditing();
      return;
    }
    setFieldError(undefined);
    savingRef.current = true;
    updateMutation.mutate(
      { id: session.id, request: { title: parsed.data } },
      {
        onSuccess: finishEditing,
        onError: (failure) => {
          if (isNotFoundError(failure)) {
            onGone(SESSION_ALREADY_DELETED_STATUS);
            return;
          }
          showError(pathErrorsFromApi(failure)?.get('title') ?? TITLE_SAVE_FAILED_MESSAGE);
        },
        onSettled: () => {
          savingRef.current = false;
        },
      },
    );
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancel();
    }
  };

  if (!editing) {
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <h2
          id="session-title"
          tabIndex={-1}
          className="m-0 min-w-0 text-2xl font-bold [overflow-wrap:anywhere] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {displayTitle}
        </h2>
        <Button ref={editButtonRef} variant="outline" size="sm" onClick={startEditing}>
          {EDIT_TITLE_LABEL}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {/* 편집 중에도 섹션 이름(aria-labelledby)은 유지한다 */}
      <h2 id="session-title" className="sr-only">
        {displayTitle}
      </h2>
      <form noValidate onSubmit={handleSubmit} className="flex min-w-0 flex-col gap-1">
        <label htmlFor={inputId} className="font-medium">
          {TITLE_INPUT_LABEL}
        </label>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Input
            ref={inputRef}
            id={inputId}
            value={draft}
            placeholder={sessionDisplayTitle('', session.character.name, session.createdAt)}
            onChange={(event) => {
              setDraft(event.target.value);
              setFieldError(undefined);
            }}
            onKeyDown={handleKeyDown}
            autoComplete="off"
            aria-invalid={fieldError === undefined ? undefined : true}
            aria-describedby={fieldError === undefined ? undefined : errorId}
            className="flex-1 basis-48"
          />
          <Button type="submit" className={PENDING_CLASS} aria-disabled={pending ? true : undefined} aria-busy={pending}>
            {pending ? SAVING_LABEL : SAVE_LABEL}
          </Button>
          <Button variant="outline" className={PENDING_CLASS} onClick={cancel} aria-disabled={pending ? true : undefined}>
            {CANCEL_LABEL}
          </Button>
        </div>
        {fieldError === undefined ? null : (
          <p id={errorId} role="alert" className="m-0 text-sm text-destructive-text [overflow-wrap:anywhere]">
            {fieldError}
          </p>
        )}
      </form>
    </div>
  );
}

// --- 모델 ---

interface ModelPickerProps {
  readonly session: Session;
  readonly onGone: (message: string) => void;
}

// 모델 선택: 바꾸면 바로 저장하고 polite 영역으로 알린다. 실패하면 이전 값으로 되돌린다.
function ModelPicker({ session, onGone }: ModelPickerProps) {
  const queryClient = useQueryClient();
  const modelsQuery = useModelsQuery();
  const updateMutation = useUpdateSession();
  // 저장 중에 먼저 보여 주는 값 (낙관적 갱신). undefined = 서버 값
  const [optimistic, setOptimistic] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const baseId = useId();
  const selectId = `${baseId}-model`;
  const hintId = `${baseId}-hint`;
  const warningId = `${baseId}-warning`;
  const noteId = `${baseId}-note`;
  // 대기 중(앞선 변경을 기다리는 중)인 변경도 isPending이다
  const pending = updateMutation.isPending;
  const models = modelsQuery.data;
  const currentValue = optimistic ?? session.modelProfileId;
  const chatModels = models === undefined ? [] : selectableChatModels(models.items);
  const isKnown = chatModels.some((item) => item.profileId === session.modelProfileId);
  const hasUninstalled = chatModels.some((item) => item.installed === false);
  const ollamaDown = models?.ollama.status === 'down';
  const describedBy = [...(hasUninstalled ? [hintId] : []), ...(ollamaDown ? [warningId] : [])].join(' ');

  const handleChange = (value: string) => {
    // 저장 중의 변경은 무시한다 (선택 상자는 제어 값으로 돌아간다)
    if (pending || value === currentValue) {
      return;
    }
    const item = chatModels.find((candidate) => candidate.profileId === value);
    if (item === undefined || !isModelSelectable(item)) {
      return;
    }
    setOptimistic(item.profileId);
    setStatus('');
    setError(undefined);
    updateMutation.mutate(
      { id: session.id, request: { modelProfileId: item.profileId } },
      {
        onSuccess: (updated) => {
          setOptimistic(undefined);
          setStatus(modelChangedStatus(updated.modelProfileId));
        },
        onError: (failure) => {
          setOptimistic(undefined);
          if (isNotFoundError(failure)) {
            onGone(SESSION_ALREADY_DELETED_STATUS);
            return;
          }
          if (pathErrorsFromApi(failure)?.has('modelProfileId') === true) {
            void queryClient.invalidateQueries({ queryKey: modelsQueryKey });
          }
          setError(MODEL_CHANGE_FAILED_MESSAGE);
        },
      },
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={selectId} className="font-medium">
        {MODEL_LABEL}
      </label>
      {models === undefined ? (
        <Select
          id={selectId}
          value={currentValue}
          disabled
          aria-busy={modelsQuery.isPending}
          aria-describedby={modelsQuery.isError ? noteId : undefined}
          onChange={() => undefined}
          className="w-auto"
        >
          <option value={currentValue}>{currentValue}</option>
        </Select>
      ) : (
        <Select
          id={selectId}
          value={currentValue}
          onChange={(event) => {
            handleChange(event.target.value);
          }}
          aria-busy={pending}
          aria-describedby={describedBy === '' ? undefined : describedBy}
          className="w-auto"
        >
          {isKnown ? null : (
            <option value={session.modelProfileId} disabled>
              {unknownModelLabel(session.modelProfileId)}
            </option>
          )}
          {chatModels.map((item) => (
            <option key={item.profileId} value={item.profileId} disabled={!isModelSelectable(item)}>
              {modelOptionLabel(item, models.defaultChatProfileId)}
            </option>
          ))}
        </Select>
      )}
      {models === undefined && modelsQuery.isError ? (
        <p id={noteId} className="m-0 text-sm text-destructive-text">
          {MODEL_LIST_LOAD_FAILED_MESSAGE}
        </p>
      ) : null}
      {hasUninstalled ? (
        <p id={hintId} className="m-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {UNINSTALLED_MODEL_HINT}
        </p>
      ) : null}
      {ollamaDown ? (
        <p id={warningId} className="m-0 rounded-md border border-status-warn-fg bg-status-warn-bg px-3 py-2 text-sm text-status-warn-fg">
          {OLLAMA_DOWN_WARNING}
        </p>
      ) : null}
      <p role="status" aria-live="polite" className="m-0 text-sm text-muted-foreground">
        {status}
      </p>
      {error === undefined ? null : (
        <p role="alert" className={ALERT_CLASS}>
          {error}
        </p>
      )}
    </div>
  );
}

// --- 삭제 ---

interface DeleteSessionProps {
  readonly session: Session;
  readonly displayTitle: string;
  readonly onGone: (message: string) => void;
}

function DeleteSession({ session, displayTitle, onGone }: DeleteSessionProps) {
  const deleteMutation = useDeleteSession();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const close = () => {
    if (deleteMutation.isPending) {
      return;
    }
    setOpen(false);
    setError(undefined);
  };

  const confirm = () => {
    if (deleteMutation.isPending) {
      return;
    }
    setError(undefined);
    deleteMutation.mutate(session.id, {
      onSuccess: () => {
        onGone(sessionDeletedStatus(displayTitle));
      },
      onError: (failure) => {
        if (isNotFoundError(failure)) {
          onGone(SESSION_ALREADY_DELETED_STATUS);
          return;
        }
        setError(DELETE_FAILED_MESSAGE);
      },
    });
  };

  return (
    <>
      <Button
        variant="destructive"
        onClick={() => {
          setError(undefined);
          setOpen(true);
        }}
      >
        {DELETE_SESSION_LABEL}
      </Button>
      <ConfirmDialog
        open={open}
        title={DELETE_SESSION_LABEL}
        description={
          <>
            <p className="m-0 [overflow-wrap:anywhere]">{deleteSessionQuestion(displayTitle)}</p>
            <p className="m-0 text-sm text-muted-foreground">{IRREVERSIBLE_MESSAGE}</p>
          </>
        }
        confirmLabel={DELETE_CONFIRM_LABEL}
        pending={deleteMutation.isPending}
        error={error}
        onConfirm={confirm}
        onClose={close}
      />
    </>
  );
}

// --- 메시지 ---

interface MessageListProps {
  readonly session: Session;
  readonly macroValues: MacroValues;
}

function speakerName(message: SessionMessage, macroValues: MacroValues): string {
  return message.role === 'assistant' ? macroValues.char : macroValues.user;
}

// 활성 경로의 메시지 (I4에서는 첫 인사만). 본문은 표시 시점에 치환한 평문이며 줄바꿈을 유지한다.
function MessageList({ session, macroValues }: MessageListProps) {
  const { data, error, isFetching, refetch } = useSessionMessagesQuery(session.id);

  if (data === undefined) {
    if (error === null) {
      return <p className="m-0 text-muted-foreground">{LOADING_MESSAGE}</p>;
    }
    return (
      <LoadError
        message={MESSAGES_LOAD_FAILED_MESSAGE}
        retrying={isFetching}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }

  if (data.items.length === 0) {
    return <p className="m-0 text-muted-foreground">{NO_MESSAGES_MESSAGE}</p>;
  }

  return (
    <ol aria-label="메시지" className="m-0 flex list-none flex-col gap-3 p-0">
      {data.items.map((message) => (
        <li
          key={message.id}
          className={
            message.role === 'assistant'
              ? 'flex min-w-0 max-w-full flex-col gap-1 self-start rounded-lg border border-border bg-card p-4 text-card-foreground sm:max-w-[85%]'
              : 'flex min-w-0 max-w-full flex-col gap-1 self-end rounded-lg border border-border bg-muted p-4 sm:max-w-[85%]'
          }
        >
          <p className="m-0 text-sm font-semibold [overflow-wrap:anywhere]">{speakerName(message, macroValues)}</p>
          <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{substituteMacros(message.content, macroValues)}</p>
        </li>
      ))}
    </ol>
  );
}
