import {
  CreatePersonaRequestSchema,
  PERSONA_DESCRIPTION_MAX_LENGTH,
  PERSONA_NAME_MAX_LENGTH,
  UpdatePersonaRequestSchema,
} from '@lcc/shared';
import type { CreatePersonaRequest, Persona, UpdatePersonaRequest } from '@lcc/shared';
import { useEffect, useId, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Textarea } from '../../../components/ui/textarea';
import { fieldErrorsFromApi, fieldErrorsFromZod } from '../../../lib/field-errors';
import type { FieldErrors } from '../../../lib/field-errors';
import { SAVE_FAILED_MESSAGE } from './messages';

const FIELDS = ['name', 'description'] as const;
type PersonaField = (typeof FIELDS)[number];
type PersonaFormErrors = FieldErrors<PersonaField>;

export type PersonaFormSubmit =
  | { readonly mode: 'create'; readonly request: CreatePersonaRequest }
  | { readonly mode: 'edit'; readonly request: UpdatePersonaRequest };

interface PersonaFormProps {
  // 없으면 추가, 있으면 수정
  readonly persona?: Persona;
  readonly pending: boolean;
  // 저장 요청. 실패하면 오류를 던진다 (서버 검증 오류는 필드에 표시한다).
  readonly onSubmit: (submit: PersonaFormSubmit) => Promise<void>;
  readonly onCancel: () => void;
}

// 페르소나 추가/수정 인라인 폼. 열리면 이름 입력에 포커스를 둔다.
export function PersonaForm({ persona, pending, onSubmit, onCancel }: PersonaFormProps) {
  const [name, setName] = useState(persona?.name ?? '');
  const [description, setDescription] = useState(persona?.description ?? '');
  const [errors, setErrors] = useState<PersonaFormErrors>({});
  const nameRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const submittingRef = useRef(false);
  const baseId = useId();
  const ids = {
    title: `${baseId}-title`,
    name: `${baseId}-name`,
    nameHint: `${baseId}-name-hint`,
    nameError: `${baseId}-name-error`,
    description: `${baseId}-description`,
    descriptionHint: `${baseId}-description-hint`,
    descriptionError: `${baseId}-description-error`,
  };

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  // 첫 번째로 잘못된 필드에 포커스를 옮긴다 (폼 오류만 있으면 role=alert로 읽힌다)
  const focusFirstInvalid = (next: PersonaFormErrors) => {
    if (next.name !== undefined) {
      nameRef.current?.focus();
    } else if (next.description !== undefined) {
      descriptionRef.current?.focus();
    }
  };

  // 사용자가 필드를 고치면 그 필드의 이전 오류를 지운다 (폼 오류는 다음 제출까지 둔다)
  const clearFieldError = (field: PersonaField) => {
    setErrors((previous) => {
      if (previous[field] === undefined) {
        return previous;
      }
      const { name: nameError, description: descriptionError, form } = previous;
      return {
        ...(field !== 'name' && nameError !== undefined ? { name: nameError } : {}),
        ...(field !== 'description' && descriptionError !== undefined ? { description: descriptionError } : {}),
        ...(form === undefined ? {} : { form }),
      };
    });
  };

  const showErrors = (next: PersonaFormErrors) => {
    setErrors(next);
    focusFirstInvalid(next);
  };

  const validate = (): { readonly ok: true; readonly submit: PersonaFormSubmit } | { readonly ok: false; readonly errors: PersonaFormErrors } => {
    if (persona === undefined) {
      const parsed = CreatePersonaRequestSchema.safeParse({ name, description });
      return parsed.success
        ? { ok: true, submit: { mode: 'create', request: { name: parsed.data.name, description: parsed.data.description } } }
        : { ok: false, errors: fieldErrorsFromZod(FIELDS, parsed.error) };
    }
    // 수정: 바뀐 항목만 보낸다 (아무것도 바뀌지 않으면 스키마가 폼 오류를 낸다)
    const parsed = UpdatePersonaRequestSchema.safeParse({
      ...(name !== persona.name ? { name } : {}),
      ...(description !== persona.description ? { description } : {}),
    });
    if (!parsed.success) {
      return { ok: false, errors: fieldErrorsFromZod(FIELDS, parsed.error) };
    }
    const request: UpdatePersonaRequest = {
      ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }),
      ...(parsed.data.description === undefined ? {} : { description: parsed.data.description }),
    };
    return { ok: true, submit: { mode: 'edit', request } };
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement, SubmitEvent>) => {
    event.preventDefault();
    // 중복 제출 방지: 요청 중이면 무시한다 (pending prop이 반영되기 전의 연속 제출도 막는다)
    if (pending || submittingRef.current) {
      return;
    }
    const result = validate();
    if (!result.ok) {
      showErrors(result.errors);
      return;
    }
    setErrors({});
    submittingRef.current = true;
    onSubmit(result.submit)
      .catch((error: unknown) => {
        showErrors(fieldErrorsFromApi(FIELDS, error) ?? { form: SAVE_FAILED_MESSAGE });
      })
      .finally(() => {
        submittingRef.current = false;
      });
  };

  // 서버 검증(zod max)과 같은 기준(UTF-16 길이)으로 센다
  const nameLength = name.length;
  const descriptionLength = description.length;
  const title = persona === undefined ? '새 페르소나' : `‘${persona.name}’ 수정`;

  return (
    <form
      aria-labelledby={ids.title}
      noValidate
      onSubmit={handleSubmit}
      className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-card p-4 text-card-foreground"
    >
      <p id={ids.title} className="m-0 font-semibold [overflow-wrap:anywhere]">
        {title}
      </p>

      <div className="flex flex-col gap-1">
        <label htmlFor={ids.name} className="font-medium">
          이름
        </label>
        <Input
          ref={nameRef}
          id={ids.name}
          name="name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            clearFieldError('name');
          }}
          autoComplete="off"
          aria-invalid={errors.name === undefined ? undefined : true}
          aria-describedby={errors.name === undefined ? ids.nameHint : `${ids.nameError} ${ids.nameHint}`}
        />
        {errors.name === undefined ? null : (
          <p id={ids.nameError} className="m-0 text-sm text-destructive-text">
            {errors.name}
          </p>
        )}
        <p id={ids.nameHint} className="m-0 text-sm text-muted-foreground">
          {`${String(nameLength)}/${String(PERSONA_NAME_MAX_LENGTH)}`}
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={ids.description} className="font-medium">
          설명
        </label>
        <Textarea
          ref={descriptionRef}
          id={ids.description}
          name="description"
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
            clearFieldError('description');
          }}
          rows={4}
          aria-invalid={errors.description === undefined ? undefined : true}
          aria-describedby={
            errors.description === undefined ? ids.descriptionHint : `${ids.descriptionError} ${ids.descriptionHint}`
          }
        />
        {errors.description === undefined ? null : (
          <p id={ids.descriptionError} className="m-0 text-sm text-destructive-text">
            {errors.description}
          </p>
        )}
        <p id={ids.descriptionHint} className="m-0 text-sm text-muted-foreground">
          {`${String(descriptionLength)}/${String(PERSONA_DESCRIPTION_MAX_LENGTH)}`}
        </p>
      </div>

      {errors.form === undefined ? null : (
        <p
          role="alert"
          className="m-0 rounded-md border border-status-down-fg bg-status-down-bg px-3 py-2 text-status-down-fg"
        >
          {errors.form}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} aria-busy={pending}>
          {pending ? '저장 중…' : '저장'}
        </Button>
        <Button variant="outline" onClick={onCancel}>
          취소
        </Button>
      </div>
    </form>
  );
}
