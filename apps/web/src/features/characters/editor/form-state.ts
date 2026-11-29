import type {
  Character,
  CharacterLang,
  CreateCharacterRequest,
  PublishCharacterVersionRequest,
} from '@lcc/shared';

import type { PathErrors } from '../../../lib/field-errors';

// 캐릭터 편집 폼의 상태와 변환 (순수 함수, React 비의존)

export const SCALAR_FIELDS = [
  'name',
  'description',
  'personality',
  'scenario',
  'greeting',
  'lang',
  'systemPrompt',
  'postHistoryInstructions',
] as const;
export type ScalarField = (typeof SCALAR_FIELDS)[number];

export const LIST_FIELDS = ['alternateGreetings', 'exampleDialogs'] as const;
export type ListField = (typeof LIST_FIELDS)[number];

// 목록 항목. key는 목록 안에서만 고유한 렌더링/오류 연결용 값이다 (서버로 보내지 않는다)
export interface ListItem {
  readonly key: number;
  readonly value: string;
}

export interface CharacterFormValues {
  readonly name: string;
  readonly description: string;
  readonly personality: string;
  readonly scenario: string;
  readonly greeting: string;
  readonly alternateGreetings: readonly ListItem[];
  readonly exampleDialogs: readonly ListItem[];
  readonly systemPrompt: string;
  readonly postHistoryInstructions: string;
  readonly lang: CharacterLang;
}

function toListItems(values: readonly string[]): readonly ListItem[] {
  return values.map((value, index) => ({ key: index, value }));
}

// 새 항목의 key: 지금 있는 key 중 가장 큰 값 + 1 (같은 목록 안에서 겹치지 않는다)
export function nextListKey(items: readonly ListItem[]): number {
  return items.reduce((max, item) => Math.max(max, item.key), -1) + 1;
}

export function emptyFormValues(): CharacterFormValues {
  return {
    name: '',
    description: '',
    personality: '',
    scenario: '',
    greeting: '',
    alternateGreetings: [],
    exampleDialogs: [],
    systemPrompt: '',
    postHistoryInstructions: '',
    lang: 'ko',
  };
}

export function formValuesFromCharacter(character: Character): CharacterFormValues {
  const version = character.currentVersion;
  return {
    name: character.name,
    description: version.description,
    personality: version.personality,
    scenario: version.scenario,
    greeting: version.greeting,
    alternateGreetings: toListItems(version.alternateGreetings),
    exampleDialogs: toListItems(version.exampleDialogs),
    systemPrompt: version.systemPrompt,
    postHistoryInstructions: version.postHistoryInstructions,
    lang: version.lang,
  };
}

// 버전 내용 (이름 제외). 키 순서가 고정되어 있어 JSON 비교에 쓸 수 있다.
function contentOf(values: CharacterFormValues) {
  return {
    description: values.description,
    personality: values.personality,
    scenario: values.scenario,
    greeting: values.greeting,
    alternateGreetings: values.alternateGreetings.map((item) => item.value),
    exampleDialogs: values.exampleDialogs.map((item) => item.value),
    systemPrompt: values.systemPrompt,
    postHistoryInstructions: values.postHistoryInstructions,
    lang: values.lang,
  };
}

export function toCreateRequest(values: CharacterFormValues): CreateCharacterRequest {
  return { name: values.name, ...contentOf(values) };
}

export function toPublishRequest(values: CharacterFormValues, baseVersionNo: number): PublishCharacterVersionRequest {
  return { baseVersionNo, ...contentOf(values) };
}

// 프롬프트 내용(버전에 저장되는 필드)이 기준과 다른지
export function isContentDirty(values: CharacterFormValues, baseline: CharacterFormValues): boolean {
  return JSON.stringify(contentOf(values)) !== JSON.stringify(contentOf(baseline));
}

// 서버는 이름 앞뒤 공백을 지우므로 공백만 바꾼 것은 변경으로 보지 않는다
export function isNameDirty(values: CharacterFormValues, baseline: CharacterFormValues): boolean {
  return values.name.trim() !== baseline.name.trim();
}

export function isFormDirty(values: CharacterFormValues, baseline: CharacterFormValues): boolean {
  return isNameDirty(values, baseline) || isContentDirty(values, baseline);
}

// 토큰 추정 요청 본문: 캐릭터 정의 블록(①)에 들어가는 필드만. 공백뿐인 예시 대화 항목은 뺀다.
export interface TokenEstimatePayload {
  readonly systemPrompt: string;
  readonly description: string;
  readonly personality: string;
  readonly scenario: string;
  readonly exampleDialogs: readonly string[];
}

export type TokenEstimateSource = Pick<
  CharacterFormValues,
  'systemPrompt' | 'description' | 'personality' | 'scenario' | 'exampleDialogs'
>;

export function tokenEstimatePayload(values: TokenEstimateSource): TokenEstimatePayload {
  return {
    systemPrompt: values.systemPrompt,
    description: values.description,
    personality: values.personality,
    scenario: values.scenario,
    exampleDialogs: values.exampleDialogs.map((item) => item.value).filter((value) => value.trim() !== ''),
  };
}

// 세는 필드가 모두 비어 있으면 요청 없이 0 토큰으로 본다
export function isTokenEstimatePayloadEmpty(payload: TokenEstimatePayload): boolean {
  return (
    payload.systemPrompt === '' &&
    payload.description === '' &&
    payload.personality === '' &&
    payload.scenario === '' &&
    payload.exampleDialogs.length === 0
  );
}

// --- 오류 ---

// 목록 오류: list는 목록 전체(개수 초과 등), items는 항목 key별 메시지
export interface ListErrors {
  readonly list?: string;
  readonly items: ReadonlyMap<number, string>;
}

export interface EditorErrors {
  readonly fields: Readonly<Partial<Record<ScalarField, string>>>;
  readonly lists: Readonly<Record<ListField, ListErrors>>;
  // 특정 필드에 대응하지 않는 오류
  readonly form?: string;
}

export function emptyErrors(): EditorErrors {
  return {
    fields: {},
    lists: { alternateGreetings: { items: new Map() }, exampleDialogs: { items: new Map() } },
  };
}

function isScalarField(value: string): value is ScalarField {
  return SCALAR_FIELDS.some((field) => field === value);
}

function isListField(value: string): value is ListField {
  return LIST_FIELDS.some((field) => field === value);
}

// 전체 경로 오류를 폼 오류로 바꾼다. 'alternateGreetings.2'는 그 순간의 3번째 항목(key)에, 'alternateGreetings'는 목록 전체에 붙는다.
// 알 수 없는 경로는 form 오류(fallback)로 모은다.
export function editorErrorsFromPaths(paths: PathErrors, values: CharacterFormValues, fallback: string): EditorErrors {
  const fields: Partial<Record<ScalarField, string>> = {};
  const listMessages: Record<ListField, { list?: string; items: Map<number, string> }> = {
    alternateGreetings: { items: new Map() },
    exampleDialogs: { items: new Map() },
  };
  let hasUnknown = false;

  for (const [path, message] of paths) {
    const [head = '', second, ...rest] = path.split('.');
    if (isScalarField(head) && second === undefined) {
      fields[head] ??= message;
      continue;
    }
    if (isListField(head) && rest.length === 0) {
      const target = listMessages[head];
      const index = second === undefined ? Number.NaN : Number(second);
      const item = Number.isInteger(index) ? values[head][index] : undefined;
      if (item !== undefined) {
        if (!target.items.has(item.key)) {
          target.items.set(item.key, message);
        }
      } else {
        target.list ??= message;
      }
      continue;
    }
    hasUnknown = true;
  }

  return { fields, lists: listMessages, ...(hasUnknown ? { form: fallback } : {}) };
}

export function hasAnyError(errors: EditorErrors): boolean {
  return (
    errors.form !== undefined ||
    SCALAR_FIELDS.some((field) => errors.fields[field] !== undefined) ||
    LIST_FIELDS.some((field) => errors.lists[field].list !== undefined || errors.lists[field].items.size > 0)
  );
}

export function withoutFieldError(errors: EditorErrors, field: ScalarField): EditorErrors {
  if (errors.fields[field] === undefined) {
    return errors;
  }
  const fields: Partial<Record<ScalarField, string>> = {};
  for (const key of SCALAR_FIELDS) {
    const message = errors.fields[key];
    if (key !== field && message !== undefined) {
      fields[key] = message;
    }
  }
  return { ...errors, fields };
}

// 목록 항목을 고치면 그 항목의 오류를, 항목을 추가/삭제하면 목록 전체 오류와 삭제된 항목의 오류를 지운다
export function withoutListErrors(
  errors: EditorErrors,
  field: ListField,
  options: { readonly itemKey?: number; readonly clearList: boolean },
): EditorErrors {
  const current = errors.lists[field];
  const removeItem = options.itemKey !== undefined && current.items.has(options.itemKey);
  const removeList = options.clearList && current.list !== undefined;
  if (!removeItem && !removeList) {
    return errors;
  }
  const items = new Map(current.items);
  if (options.itemKey !== undefined) {
    items.delete(options.itemKey);
  }
  const next: ListErrors = removeList || current.list === undefined ? { items } : { list: current.list, items };
  return { ...errors, lists: { ...errors.lists, [field]: next } };
}
