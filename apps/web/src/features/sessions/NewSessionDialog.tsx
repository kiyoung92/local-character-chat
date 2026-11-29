import { substituteMacros, macroUserName } from '@lcc/shared';
import type { Character, CreateSessionRequest, Persona } from '@lcc/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject, SyntheticEvent } from 'react';

import { isConflictError, isNotFoundError } from '../../api/characters';
import { ApiClientError } from '../../api/client';
import { modelsQueryKey, useModelsQuery } from '../../api/models';
import { usePersonasQuery } from '../../api/personas';
import { useCreateSession } from '../../api/sessions';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { pathErrorsFromApi } from '../../lib/field-errors';
import { LOADING_MESSAGE } from '../characters/messages';
import { isModelSelectable, modelOptionLabel, selectableChatModels } from './display';
import {
  CANCEL_LABEL,
  COLLAPSE_LABEL,
  CREATE_CHARACTER_NOT_FOUND_MESSAGE,
  CREATE_CONFLICT_MESSAGE,
  CREATE_FAILED_MESSAGE,
  CREATE_MODEL_INVALID_MESSAGE,
  CREATE_PERSONA_NOT_FOUND_MESSAGE,
  EMPTY_GREETING_PREVIEW,
  FALLBACK_MODEL_LABEL,
  GREETING_LEGEND,
  MODEL_LABEL,
  MODEL_LIST_LOAD_FAILED_MESSAGE,
  NEW_SESSION_LABEL,
  NO_GREETING_MESSAGE,
  NO_PERSONA_LABEL,
  OLLAMA_DOWN_WARNING,
  PERSONA_LABEL,
  PERSONA_LIST_LOAD_FAILED_MESSAGE,
  PRIMARY_GREETING_LABEL,
  SHOW_FULL_LABEL,
  STARTING_SESSION_LABEL,
  START_SESSION_LABEL,
  UNINSTALLED_MODEL_HINT,
  alternateGreetingLabel,
} from './messages';

// 서버 404 본문의 message로 캐릭터/페르소나 404를 구분한다 (apps/api sessions.service 매핑과 같은 문자열)
const CHARACTER_NOT_FOUND_API_MESSAGE = 'Character not found';
const PERSONA_NOT_FOUND_API_MESSAGE = 'Persona not found';

// 첫 인사 미리보기 길이 (치환 후 코드 포인트 기준). 더 길면 "전체 보기"로 펼친다
export const GREETING_OPTION_PREVIEW_LENGTH = 100;

// 요청 중(aria-disabled) 버튼의 모양
const PENDING_CLASS = 'aria-disabled:cursor-progress aria-disabled:opacity-75';

interface NewSessionDialogProps {
  readonly open: boolean;
  readonly character: Character;
  // 취소 버튼, Esc, 브라우저가 닫은 경우 모두 호출된다. 실제로 닫는 것은 open을 false로 바꾸는 쪽이다.
  readonly onClose: () => void;
}

// 새 대화 대화상자 (네이티브 <dialog>, ConfirmDialog와 같은 열기/닫기/포커스 복귀 방식).
// 열릴 때 첫 입력(페르소나)에 포커스를 두고, 닫히면 열기 전 포커스("새 대화" 버튼)로 돌아간다.
// 페르소나/모델 목록은 열려 있는 동안에만 불러온다 (상세 화면을 여는 것만으로는 요청하지 않는다).
export function NewSessionDialog({ open, character, onClose }: NewSessionDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstFieldRef = useRef<HTMLSelectElement>(null);
  const triggerRef = useRef<Element | null>(null);
  const titleId = useId();
  const createMutation = useCreateSession();
  const pending = createMutation.isPending;
  const [nativeCloseCount, setNativeCloseCount] = useState(0);

  // DOM의 dialog.open을 항상 open prop에 맞춘다
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) {
      return;
    }
    if (open) {
      if (!dialog.open) {
        triggerRef.current ??= document.activeElement;
        dialog.showModal();
        firstFieldRef.current?.focus();
      }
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

  const requestClose = () => {
    if (!pending) {
      onClose();
    }
  };

  // Esc: 요청 중이면 무시한다
  const handleCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    requestClose();
  };

  // 브라우저가 직접 닫은 경우 상태를 맞춘다 (open이 true로 남으면 다음 effect에서 다시 연다)
  const handleClose = () => {
    if (!open) {
      return;
    }
    requestClose();
    setNativeCloseCount((count) => count + 1);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClose={handleClose}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(36rem,calc(100vw-2rem))] overflow-y-auto rounded-lg border border-border bg-card p-0 text-card-foreground backdrop:bg-black/50"
    >
      {open ? (
        <NewSessionForm
          character={character}
          titleId={titleId}
          firstFieldRef={firstFieldRef}
          mutation={createMutation}
          onCancel={requestClose}
        />
      ) : null}
    </dialog>
  );
}

interface NewSessionFormProps {
  readonly character: Character;
  readonly titleId: string;
  readonly firstFieldRef: RefObject<HTMLSelectElement | null>;
  readonly mutation: ReturnType<typeof useCreateSession>;
  readonly onCancel: () => void;
}

function NewSessionForm({ character, titleId, firstFieldRef, mutation, onCancel }: NewSessionFormProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // 실패하면 바로 "페르소나 없음"으로 시작할 수 있게 재시도하지 않는다 (설정 화면은 기본 재시도 유지)
  const personasQuery = usePersonasQuery({ retry: false });
  const modelsQuery = useModelsQuery();
  // undefined = 사용자가 고르지 않음 → 기본값을 따른다 (목록이 다시 불러와져도 기본값이 반영된다)
  const [personaChoice, setPersonaChoice] = useState<string | undefined>(undefined);
  const [modelChoice, setModelChoice] = useState<string | undefined>(undefined);
  const [greetingChoice, setGreetingChoice] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState<string | undefined>(undefined);
  // 중복 제출 방지 (isPending이 반영되기 전의 연속 클릭도 막는다)
  const submittingRef = useRef(false);
  const baseId = useId();
  const ids = {
    persona: `${baseId}-persona`,
    personaNote: `${baseId}-persona-note`,
    model: `${baseId}-model`,
    modelHint: `${baseId}-model-hint`,
    modelNote: `${baseId}-model-note`,
    modelWarning: `${baseId}-model-warning`,
    greetingName: `${baseId}-greeting`,
  };
  const version = character.currentVersion;
  const pending = mutation.isPending;

  // --- 페르소나 ---
  const personas: readonly Persona[] = personasQuery.data?.items ?? [];
  const defaultPersonaValue = personas.find((persona) => persona.isDefault)?.id ?? '';
  const personaValue =
    personaChoice !== undefined && (personaChoice === '' || personas.some((persona) => persona.id === personaChoice))
      ? personaChoice
      : defaultPersonaValue;
  const selectedPersona = personas.find((persona) => persona.id === personaValue) ?? null;
  const personasFailed = personasQuery.data === undefined && personasQuery.isError;

  // --- 모델 ---
  const models = modelsQuery.data;
  const chatModels = models === undefined ? [] : selectableChatModels(models.items);
  const enabledModels = chatModels.filter(isModelSelectable);
  const defaultModel =
    enabledModels.find((item) => item.profileId === models?.defaultChatProfileId) ?? enabledModels[0];
  const selectedModel =
    (modelChoice === undefined ? undefined : enabledModels.find((item) => item.profileId === modelChoice)) ?? defaultModel;
  const modelsFailed = models === undefined && modelsQuery.isError;
  const hasUninstalled = chatModels.some((item) => item.installed === false);
  const noSelectableModel = models !== undefined && selectedModel === undefined;
  const ollamaDown = models?.ollama.status === 'down';
  const modelDescribedBy = [
    ...(hasUninstalled || noSelectableModel ? [ids.modelHint] : []),
    ...(ollamaDown ? [ids.modelWarning] : []),
  ].join(' ');

  // --- 첫 인사 ---
  const greetings = [version.greeting, ...version.alternateGreetings];
  const hasGreetingChoice = version.greeting.trim() !== '' || version.alternateGreetings.length > 0;
  // 버전이 바뀌어(409 뒤 다시 불러옴) 범위를 벗어나면 첫 인사로 돌린다
  const greetingIndex = greetingChoice < greetings.length ? greetingChoice : 0;
  const macroValues = {
    char: character.name,
    user: macroUserName(selectedPersona?.name ?? null, version.lang),
  };

  // 목록을 불러오는 동안과 고를 수 있는 모델이 없을 때는 시작할 수 없다 (/api/models 실패는 기본 모델로 시작)
  const canStart = !personasQuery.isPending && !modelsQuery.isPending && !noSelectableModel;
  const startBlocked = pending || !canStart;

  const toggleExpanded = (index: number) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  };

  const showFailure = (failure: unknown) => {
    if (isConflictError(failure)) {
      // 캐릭터 최신 버전은 useCreateSession의 무효화가 이미 다시 불러왔다
      setError(CREATE_CONFLICT_MESSAGE);
      return;
    }
    if (isNotFoundError(failure)) {
      const apiMessage = failure instanceof ApiClientError ? failure.apiError?.error.message : undefined;
      if (apiMessage === PERSONA_NOT_FOUND_API_MESSAGE) {
        // 페르소나 목록은 무효화로 다시 불러왔다. 기본 페르소나(없으면 "페르소나 없음")로 되돌린다
        setPersonaChoice(undefined);
        setError(CREATE_PERSONA_NOT_FOUND_MESSAGE);
        return;
      }
      if (apiMessage === CHARACTER_NOT_FOUND_API_MESSAGE) {
        setError(CREATE_CHARACTER_NOT_FOUND_MESSAGE);
        return;
      }
    }
    if (pathErrorsFromApi(failure)?.has('modelProfileId') === true) {
      setModelChoice(undefined);
      void queryClient.invalidateQueries({ queryKey: modelsQueryKey });
      setError(CREATE_MODEL_INVALID_MESSAGE);
      return;
    }
    setError(CREATE_FAILED_MESSAGE);
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement, SubmitEvent>) => {
    event.preventDefault();
    if (submittingRef.current || startBlocked) {
      return;
    }
    submittingRef.current = true;
    setError(undefined);
    // personaId는 항상 명시적으로 보낸다 (서버는 기본 페르소나를 고르지 않는다).
    // /api/models를 불러오지 못했으면 modelProfileId를 빼서 서버 기본 모델(defaults.chat)로 시작한다.
    const request: CreateSessionRequest = {
      characterId: character.id,
      characterVersionNo: version.versionNo,
      personaId: selectedPersona?.id ?? null,
      greetingIndex,
      ...(selectedModel === undefined ? {} : { modelProfileId: selectedModel.profileId }),
    };
    mutation.mutate(request, {
      onSuccess: (session) => {
        void navigate({ to: '/sessions/$id', params: { id: session.id } });
      },
      onError: showFailure,
      onSettled: () => {
        submittingRef.current = false;
      },
    });
  };

  return (
    <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4 p-6">
      <h2 id={titleId} className="m-0 text-lg font-semibold">
        {NEW_SESSION_LABEL}
      </h2>
      <p className="m-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">{character.name}</p>

      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={ids.persona} className="font-medium">
          {PERSONA_LABEL}
        </label>
        <Select
          ref={firstFieldRef}
          id={ids.persona}
          value={personaValue}
          onChange={(event) => {
            setPersonaChoice(event.target.value);
          }}
          aria-busy={personasQuery.isPending}
          aria-describedby={personasFailed || personasQuery.isPending ? ids.personaNote : undefined}
        >
          <option value="">{NO_PERSONA_LABEL}</option>
          {personas.map((persona) => (
            <option key={persona.id} value={persona.id}>
              {persona.name}
            </option>
          ))}
        </Select>
        {personasFailed ? (
          <p id={ids.personaNote} className="m-0 text-sm text-destructive-text">
            {PERSONA_LIST_LOAD_FAILED_MESSAGE}
          </p>
        ) : personasQuery.isPending ? (
          <p id={ids.personaNote} className="m-0 text-sm text-muted-foreground">
            {LOADING_MESSAGE}
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={ids.model} className="font-medium">
          {MODEL_LABEL}
        </label>
        {models === undefined ? (
          // 불러오는 동안과 실패했을 때 모두 비활성 (대화 화면 ModelPicker와 같다). 실패하면 기본 모델로 시작한다
          <>
            <Select
              id={ids.model}
              value=""
              disabled
              aria-busy={modelsQuery.isPending}
              aria-describedby={modelsFailed ? ids.modelNote : undefined}
              onChange={() => undefined}
            >
              <option value="">{modelsFailed ? FALLBACK_MODEL_LABEL : LOADING_MESSAGE}</option>
            </Select>
            {modelsFailed ? (
              <p id={ids.modelNote} className="m-0 text-sm text-destructive-text">
                {MODEL_LIST_LOAD_FAILED_MESSAGE}
              </p>
            ) : null}
          </>
        ) : (
          <Select
            id={ids.model}
            value={selectedModel?.profileId ?? ''}
            onChange={(event) => {
              setModelChoice(event.target.value);
            }}
            aria-describedby={modelDescribedBy === '' ? undefined : modelDescribedBy}
          >
            {selectedModel === undefined ? <option value="" disabled /> : null}
            {chatModels.map((item) => (
              <option key={item.profileId} value={item.profileId} disabled={!isModelSelectable(item)}>
                {modelOptionLabel(item, models.defaultChatProfileId)}
              </option>
            ))}
          </Select>
        )}
        {hasUninstalled || noSelectableModel ? (
          <p id={ids.modelHint} className="m-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {UNINSTALLED_MODEL_HINT}
          </p>
        ) : null}
        {ollamaDown ? (
          <p
            id={ids.modelWarning}
            className="m-0 rounded-md border border-status-warn-fg bg-status-warn-bg px-3 py-2 text-sm text-status-warn-fg"
          >
            {OLLAMA_DOWN_WARNING}
          </p>
        ) : null}
      </div>

      {hasGreetingChoice ? (
        <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <legend className="mb-1 p-0 font-medium">{GREETING_LEGEND}</legend>
          {greetings.map((text, index) => {
            const optionId = `${ids.greetingName}-${String(index)}`;
            const previewId = `${optionId}-preview`;
            const full = substituteMacros(text, macroValues);
            const isTruncated = Array.from(full).length > GREETING_OPTION_PREVIEW_LENGTH;
            const isExpanded = expanded.has(index);
            const shown = isTruncated && !isExpanded ? `${Array.from(full).slice(0, GREETING_OPTION_PREVIEW_LENGTH).join('')}…` : full;
            return (
              <div key={optionId} className="flex min-w-0 flex-col gap-1 rounded-md border border-border p-3">
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    id={optionId}
                    name={ids.greetingName}
                    value={String(index)}
                    checked={greetingIndex === index}
                    onChange={() => {
                      setGreetingChoice(index);
                    }}
                    aria-describedby={previewId}
                    className="size-4 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  />
                  <label htmlFor={optionId} className="font-medium">
                    {index === 0 ? PRIMARY_GREETING_LABEL : alternateGreetingLabel(index)}
                  </label>
                </div>
                {full.trim() === '' ? (
                  <p id={previewId} className="m-0 text-sm text-muted-foreground">
                    {EMPTY_GREETING_PREVIEW}
                  </p>
                ) : (
                  <p id={previewId} className="m-0 whitespace-pre-line text-sm [overflow-wrap:anywhere]">
                    {shown}
                  </p>
                )}
                {isTruncated ? (
                  <Button
                    variant="link"
                    size="sm"
                    className="self-start px-0"
                    aria-expanded={isExpanded}
                    aria-controls={previewId}
                    onClick={() => {
                      toggleExpanded(index);
                    }}
                  >
                    {isExpanded ? COLLAPSE_LABEL : SHOW_FULL_LABEL}
                  </Button>
                ) : null}
              </div>
            );
          })}
        </fieldset>
      ) : (
        <p className="m-0 text-sm text-muted-foreground">{NO_GREETING_MESSAGE}</p>
      )}

      {error === undefined ? null : (
        <p role="alert" className="m-0 rounded-md border border-status-down-fg bg-status-down-bg px-3 py-2 text-status-down-fg">
          {error}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          className={PENDING_CLASS}
          onClick={onCancel}
          aria-disabled={pending ? true : undefined}
        >
          {CANCEL_LABEL}
        </Button>
        <Button
          type="submit"
          className={PENDING_CLASS}
          aria-disabled={startBlocked ? true : undefined}
          aria-busy={pending}
        >
          {pending ? STARTING_SESSION_LABEL : START_SESSION_LABEL}
        </Button>
      </div>
    </form>
  );
}
