import {
  CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT,
  CHARACTER_DESCRIPTION_MAX_LENGTH,
  CHARACTER_EXAMPLE_DIALOGS_MAX_COUNT,
  CHARACTER_LIST_ENTRY_MAX_LENGTH,
  CHARACTER_NAME_MAX_LENGTH,
  CHARACTER_POST_HISTORY_MAX_LENGTH,
  CHARACTER_TEXT_MAX_LENGTH,
  CreateCharacterRequestSchema,
} from '@lcc/shared';
import type { Character, CharacterId, CharacterLang } from '@lcc/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';

import {
  characterQueryOptions,
  isConflictError,
  isNotFoundError,
  useCreateCharacter,
  usePublishCharacterVersion,
  useRenameCharacter,
} from '../../../api/characters';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { Button, buttonVariants } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Textarea } from '../../../components/ui/textarea';
import { pathErrorsFromApi, pathErrorsFromZod } from '../../../lib/field-errors';
import { FIELD_LABELS } from '../labels';
import {
  CHARACTER_DELETED_MESSAGE,
  LOADED_LATEST_STATUS,
  LOAD_LATEST_CONFIRM_LABEL,
  LOAD_LATEST_CONFIRM_MESSAGE,
  LOAD_LATEST_FAILED_MESSAGE,
  LOAD_LATEST_LABEL,
  RENAME_FAILED_AFTER_PUBLISH_MESSAGE,
  SAVED_STATUS,
  SAVE_FAILED_MESSAGE,
  VERSION_CONFLICT_MESSAGE,
} from '../messages';
import {
  editorErrorsFromPaths,
  emptyErrors,
  emptyFormValues,
  formValuesFromCharacter,
  hasAnyError,
  isContentDirty,
  isFormDirty,
  isNameDirty,
  toCreateRequest,
  toPublishRequest,
  withoutFieldError,
  withoutListErrors,
} from './form-state';
import type { CharacterFormValues, EditorErrors, ListField, ListItem, ScalarField } from './form-state';
import { LangField } from './LangField';
import { ListFieldEditor } from './ListFieldEditor';
import type { ListChange } from './ListFieldEditor';
import { TokenEstimatePanel } from './TokenEstimatePanel';
import { UnsavedChangesGuard } from './UnsavedChangesGuard';
import { useTokenEstimate } from './useTokenEstimate';

type TextFieldName = Exclude<ScalarField, 'lang'>;

const ALERT_CLASS = 'm-0 rounded-md border border-status-down-fg bg-status-down-bg px-3 py-2 text-status-down-fg [overflow-wrap:anywhere]';

const EXAMPLE_DIALOGS_HINT = '항목 하나가 예시 대화 한 편입니다. 줄마다 {{user}}: 또는 {{char}}:로 시작해 주고받는 말을 적으세요.';

// 편집 기준: 편집을 시작한(또는 마지막으로 저장/불러온) 시점의 서버 상태.
// versionNo는 버전 발행의 baseVersionNo로 쓰며, 백그라운드 재조회로 바뀌지 않는다.
interface Baseline {
  readonly values: CharacterFormValues;
  readonly versionNo: number;
}

function baselineOf(character: Character | undefined): Baseline {
  return character === undefined
    ? { values: emptyFormValues(), versionNo: 0 }
    : { values: formValuesFromCharacter(character), versionNo: character.currentVersion.versionNo };
}

// 저장 결과 안내 (role=alert)
type Notice = 'conflict' | 'deleted' | 'renameFailed';

interface CharacterEditorProps {
  // 없으면 새 캐릭터 만들기, 있으면 편집. 편집은 이 값을 마운트 시점에만 읽는다 (페이지가 id로 key를 준다).
  readonly character?: Character;
}

// 캐릭터 만들기/편집 폼 (손으로 만든 폼, ADR-011 메모 참고)
export function CharacterEditor({ character }: CharacterEditorProps) {
  const characterId: CharacterId | undefined = character?.id;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const createMutation = useCreateCharacter();
  const publishMutation = usePublishCharacterVersion();
  const renameMutation = useRenameCharacter();

  const [baseline, setBaseline] = useState<Baseline>(() => baselineOf(character));
  const [values, setValues] = useState<CharacterFormValues>(baseline.values);
  const [errors, setErrors] = useState<EditorErrors>(emptyErrors);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [reloadPending, setReloadPending] = useState(false);
  const [reloadError, setReloadError] = useState<string | undefined>(undefined);

  // 요청 하나만 보내도록 하는 가드 (saving 상태가 반영되기 전의 연속 제출도 막는다)
  const savingRef = useRef(false);
  const reloadingRef = useRef(false);
  // 저장 성공 뒤 이동은 변경 확인 없이 보낸다
  const allowNavigationRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeadingRef = useRef(false);

  const baseId = useId();
  const headingId = `${baseId}-heading`;

  const isEdit = characterId !== undefined;
  const dirty = isFormDirty(values, baseline.values);
  const estimate = useTokenEstimate(values);

  // 오류를 그린 뒤 DOM 순서상 첫 번째 잘못된 입력으로 포커스를 옮긴다 (닫힌 "고급" 안이면 먼저 연다)
  useEffect(() => {
    if (focusRequest === 0) {
      return;
    }
    const target = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-focus-on-error]');
    if (target === null || target === undefined) {
      return;
    }
    const details = target.closest('details');
    if (details !== null && !details.open) {
      details.open = true;
    }
    target.focus();
  }, [focusRequest]);

  // 최신 버전을 불러온 뒤 제목으로 포커스를 옮긴다 (대화상자의 포커스 복원보다 뒤에 실행된다)
  useEffect(() => {
    if (focusHeadingRef.current) {
      focusHeadingRef.current = false;
      headingRef.current?.focus();
    }
  });

  const showErrors = (next: EditorErrors) => {
    setErrors(next);
    if (hasAnyError(next)) {
      setFocusRequest((count) => count + 1);
    }
  };

  // 다음 동작이 시작되면 이전 상태 문구를 지운다
  const clearStatus = () => {
    setStatus('');
  };

  const updateText = (field: TextFieldName, value: string) => {
    setValues((previous) => ({ ...previous, [field]: value }));
    setErrors((previous) => withoutFieldError(previous, field));
    clearStatus();
  };

  const updateLang = (lang: CharacterLang) => {
    setValues((previous) => ({ ...previous, lang }));
    setErrors((previous) => withoutFieldError(previous, 'lang'));
    clearStatus();
  };

  const updateList = (field: ListField, items: readonly ListItem[], change: ListChange) => {
    setValues((previous) => ({ ...previous, [field]: items }));
    setErrors((previous) =>
      withoutListErrors(previous, field, { itemKey: change.key, clearList: change.kind !== 'edit' }),
    );
    clearStatus();
  };

  // 저장 실패 공통 처리. submitted는 요청을 보낸 시점의 입력 (항목 경로를 그 시점 항목에 연결한다).
  const handleSaveError = (error: unknown, submitted: CharacterFormValues) => {
    if (isConflictError(error)) {
      setNotice('conflict');
      return;
    }
    if (isNotFoundError(error)) {
      setNotice('deleted');
      return;
    }
    const paths = pathErrorsFromApi(error);
    showErrors(
      paths === undefined
        ? { ...emptyErrors(), form: SAVE_FAILED_MESSAGE }
        : editorErrorsFromPaths(paths, submitted, SAVE_FAILED_MESSAGE),
    );
  };

  const goToDetail = (id: CharacterId) => {
    allowNavigationRef.current = true;
    void navigate({ to: '/characters/$id', params: { id }, state: { flash: SAVED_STATUS } });
  };

  const saveNew = async (submitted: CharacterFormValues): Promise<void> => {
    try {
      const created = await createMutation.mutateAsync(toCreateRequest(submitted));
      goToDetail(created.id);
    } catch (error) {
      handleSaveError(error, submitted);
    }
  };

  // 내용이 바뀌었으면 먼저 새 버전을 발행하고(409 확인), 이름이 바뀌었으면 그다음 이름을 바꾼다.
  // 발행 뒤 이름 변경만 실패하면 기준을 새 버전으로 옮겨, 다시 저장할 때 이름만 보내게 한다.
  const saveExisting = async (id: CharacterId, submitted: CharacterFormValues, start: Baseline): Promise<void> => {
    let current = start;
    let published = false;
    if (isContentDirty(submitted, current.values)) {
      try {
        const saved = await publishMutation.mutateAsync({
          id,
          request: toPublishRequest(submitted, current.versionNo),
        });
        current = {
          values: { ...submitted, name: current.values.name },
          versionNo: saved.currentVersion.versionNo,
        };
        published = true;
        setBaseline(current);
      } catch (error) {
        handleSaveError(error, submitted);
        return;
      }
    }
    if (isNameDirty(submitted, current.values)) {
      try {
        const renamed = await renameMutation.mutateAsync({ id, request: { name: submitted.name } });
        current = { ...current, values: { ...current.values, name: renamed.name } };
        setBaseline(current);
      } catch (error) {
        if (published && !isNotFoundError(error)) {
          setNotice('renameFailed');
          const paths = pathErrorsFromApi(error);
          if (paths !== undefined) {
            showErrors(editorErrorsFromPaths(paths, submitted, SAVE_FAILED_MESSAGE));
          }
          return;
        }
        handleSaveError(error, submitted);
        return;
      }
    }
    goToDetail(id);
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement, SubmitEvent>) => {
    event.preventDefault();
    if (savingRef.current || (isEdit && !dirty)) {
      return;
    }
    clearStatus();
    setNotice(null);
    const submitted = values;
    // 이름과 모든 내용을 생성 요청과 같은 규칙으로 검사한다 (편집도 같은 필드 규칙을 쓴다)
    const parsed = CreateCharacterRequestSchema.safeParse(toCreateRequest(submitted));
    if (!parsed.success) {
      showErrors(editorErrorsFromPaths(pathErrorsFromZod(parsed.error), submitted, SAVE_FAILED_MESSAGE));
      return;
    }
    setErrors(emptyErrors());
    savingRef.current = true;
    setSaving(true);
    const request = characterId === undefined ? saveNew(submitted) : saveExisting(characterId, submitted, baseline);
    void request.finally(() => {
      savingRef.current = false;
      setSaving(false);
    });
  };

  const openReload = () => {
    clearStatus();
    setReloadError(undefined);
    setReloadOpen(true);
  };

  const closeReload = () => {
    if (reloadingRef.current) {
      return;
    }
    setReloadOpen(false);
    setReloadError(undefined);
  };

  // 최신 버전으로 폼과 기준을 모두 바꾼다 (입력한 내용은 버린다)
  const confirmReload = () => {
    if (characterId === undefined || reloadingRef.current) {
      return;
    }
    reloadingRef.current = true;
    setReloadPending(true);
    setReloadError(undefined);
    queryClient
      .query({ ...characterQueryOptions(characterId), staleTime: 0 })
      .then(
        (latest) => {
          const next = baselineOf(latest);
          setBaseline(next);
          setValues(next.values);
          setErrors(emptyErrors());
          setNotice(null);
          setReloadOpen(false);
          setStatus(LOADED_LATEST_STATUS);
          focusHeadingRef.current = true;
        },
        (error: unknown) => {
          if (isNotFoundError(error)) {
            setReloadOpen(false);
            setNotice('deleted');
            return;
          }
          setReloadError(LOAD_LATEST_FAILED_MESSAGE);
        },
      )
      .finally(() => {
        reloadingRef.current = false;
        setReloadPending(false);
      });
  };

  const heading = isEdit ? `‘${baseline.values.name}’ 편집` : '캐릭터 만들기';

  const textField = (field: TextFieldName, maxLength: number, rows?: number) => (
    <TextField
      label={FIELD_LABELS[field]}
      name={field}
      value={values[field]}
      maxLength={maxLength}
      error={errors.fields[field]}
      {...(rows === undefined ? {} : { rows })}
      onChange={(value) => {
        updateText(field, value);
      }}
    />
  );

  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-4">
      <h2
        ref={headingRef}
        id={headingId}
        tabIndex={-1}
        className="m-0 text-2xl font-bold [overflow-wrap:anywhere] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {heading}
      </h2>

      <div role="status" aria-live="polite" className="text-sm text-muted-foreground">
        {status}
      </div>

      <form
        ref={formRef}
        aria-labelledby={headingId}
        noValidate
        onSubmit={handleSubmit}
        className="flex min-w-0 flex-col gap-5 rounded-lg border border-border bg-card p-4 text-card-foreground sm:p-6"
      >
        {textField('name', CHARACTER_NAME_MAX_LENGTH)}
        {textField('description', CHARACTER_DESCRIPTION_MAX_LENGTH, 6)}
        {textField('personality', CHARACTER_TEXT_MAX_LENGTH)}
        {textField('scenario', CHARACTER_TEXT_MAX_LENGTH)}
        {textField('greeting', CHARACTER_TEXT_MAX_LENGTH)}

        <ListFieldEditor
          label={FIELD_LABELS.alternateGreetings}
          items={values.alternateGreetings}
          maxCount={CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT}
          maxEntryLength={CHARACTER_LIST_ENTRY_MAX_LENGTH}
          errors={errors.lists.alternateGreetings}
          onChange={(items, change) => {
            updateList('alternateGreetings', items, change);
          }}
        />

        <ListFieldEditor
          label={FIELD_LABELS.exampleDialogs}
          items={values.exampleDialogs}
          maxCount={CHARACTER_EXAMPLE_DIALOGS_MAX_COUNT}
          maxEntryLength={CHARACTER_LIST_ENTRY_MAX_LENGTH}
          errors={errors.lists.exampleDialogs}
          hint={EXAMPLE_DIALOGS_HINT}
          rows={6}
          onChange={(items, change) => {
            updateList('exampleDialogs', items, change);
          }}
        />

        <LangField value={values.lang} error={errors.fields.lang} onChange={updateLang} />

        <details className="flex min-w-0 flex-col gap-4 rounded-md border border-border p-3">
          <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring">
            고급
          </summary>
          <div className="mt-4 flex min-w-0 flex-col gap-5">
            {textField('systemPrompt', CHARACTER_TEXT_MAX_LENGTH)}
            {textField('postHistoryInstructions', CHARACTER_POST_HISTORY_MAX_LENGTH)}
          </div>
        </details>

        <TokenEstimatePanel view={estimate} />

        {notice === 'conflict' ? (
          <div role="alert" className={`${ALERT_CLASS} flex flex-col items-start gap-2`}>
            <p className="m-0">{VERSION_CONFLICT_MESSAGE}</p>
            <Button variant="outline" size="sm" onClick={openReload}>
              {LOAD_LATEST_LABEL}
            </Button>
          </div>
        ) : null}
        {notice === 'deleted' ? (
          <div role="alert" className={`${ALERT_CLASS} flex flex-col items-start gap-2`}>
            <p className="m-0">{CHARACTER_DELETED_MESSAGE}</p>
            <Link
              to="/"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
              onClick={() => {
                // 삭제된 캐릭터는 저장할 수 없으므로 변경 확인 없이 이동한다
                allowNavigationRef.current = true;
              }}
            >
              홈으로 이동
            </Link>
          </div>
        ) : null}
        {notice === 'renameFailed' ? (
          <p role="alert" className={ALERT_CLASS}>
            {RENAME_FAILED_AFTER_PUBLISH_MESSAGE}
          </p>
        ) : null}
        {errors.form === undefined ? null : (
          <p role="alert" className={ALERT_CLASS}>
            {errors.form}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            // 편집은 바뀐 것이 없으면 저장할 수 없다. 요청 중에는 disabled 대신 aria-disabled로 막아 포커스를 유지한다.
            disabled={isEdit && !dirty && !saving}
            aria-disabled={saving ? true : undefined}
            aria-busy={saving}
            className="aria-disabled:cursor-progress aria-disabled:opacity-75"
          >
            {saving ? '저장 중…' : '저장'}
          </Button>
          {characterId === undefined ? (
            <Link to="/" className={buttonVariants({ variant: 'outline' })}>
              취소
            </Link>
          ) : (
            <Link to="/characters/$id" params={{ id: characterId }} className={buttonVariants({ variant: 'outline' })}>
              취소
            </Link>
          )}
        </div>
      </form>

      <ConfirmDialog
        open={reloadOpen}
        title={LOAD_LATEST_LABEL}
        description={<p className="m-0">{LOAD_LATEST_CONFIRM_MESSAGE}</p>}
        confirmLabel={LOAD_LATEST_CONFIRM_LABEL}
        pending={reloadPending}
        error={reloadError}
        onConfirm={confirmReload}
        onClose={closeReload}
      />

      <UnsavedChangesGuard dirty={dirty} allowNavigationRef={allowNavigationRef} />
    </section>
  );
}

interface TextFieldProps {
  readonly label: string;
  readonly name: TextFieldName;
  readonly value: string;
  readonly maxLength: number;
  readonly error: string | undefined;
  // 여러 줄 입력의 기본 높이 (이름은 한 줄 입력이라 쓰지 않는다)
  readonly rows?: number;
  readonly onChange: (value: string) => void;
}

// 라벨 + 입력 + 오류 + "n/max" 글자 수. 글자 수는 서버 검증(zod max)과 같은 UTF-16 길이로 센다.
function TextField({ label, name, value, maxLength, error, rows = 4, onChange }: TextFieldProps) {
  const baseId = useId();
  const inputId = `${baseId}-input`;
  const counterId = `${baseId}-counter`;
  const errorId = `${baseId}-error`;
  const common = {
    id: inputId,
    name,
    value,
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': error === undefined ? counterId : `${errorId} ${counterId}`,
  };

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={inputId} className="font-medium">
        {label}
      </label>
      {name === 'name' ? (
        <Input
          {...common}
          autoComplete="off"
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      ) : (
        <Textarea
          {...common}
          rows={rows}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
      {error === undefined ? null : (
        <p id={errorId} className="m-0 text-sm text-destructive-text [overflow-wrap:anywhere]">
          {error}
        </p>
      )}
      <p id={counterId} className="m-0 text-sm text-muted-foreground">
        {`${String(value.length)}/${String(maxLength)}`}
      </p>
    </div>
  );
}
