import { CreateCharacterRequestSchema, PublishCharacterVersionRequestSchema } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import {
  editorErrorsFromPaths,
  emptyErrors,
  emptyFormValues,
  formValuesFromCharacter,
  hasAnyError,
  isContentDirty,
  isFormDirty,
  isNameDirty,
  isTokenEstimatePayloadEmpty,
  nextListKey,
  toCreateRequest,
  toPublishRequest,
  tokenEstimatePayload,
  withoutFieldError,
  withoutListErrors,
} from '../src/features/characters/editor/form-state';
import type { CharacterFormValues, ListItem } from '../src/features/characters/editor/form-state';
import { makeCharacter } from './support';

// 캐릭터 편집 폼의 순수 상태 로직 (AC16, AC18, AC21, AC22). 값은 모두 예시이다.

function items(...values: readonly string[]): readonly ListItem[] {
  return values.map((value, key) => ({ key, value }));
}

function sample(overrides: Partial<CharacterFormValues> = {}): CharacterFormValues {
  return { ...emptyFormValues(), name: '예시 이름', ...overrides };
}

describe('초기 값과 서버 응답 변환', () => {
  it('빈 폼은 모든 필드가 비어 있고 언어는 ko, 목록은 비어 있다', () => {
    expect(emptyFormValues()).toEqual({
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
    });
  });

  it('formValuesFromCharacter는 이름과 현재 버전의 모든 필드를 옮기고 목록 항목에 0부터 key를 붙인다', () => {
    const character = makeCharacter({
      name: '예시 캐릭터',
      currentVersion: {
        lang: 'ja',
        description: '설명',
        personality: '성격',
        scenario: '시나리오',
        greeting: '첫 인사',
        alternateGreetings: ['대체 A', '대체 B'],
        exampleDialogs: ['예시 대화 1'],
        systemPrompt: '시스템',
        postHistoryInstructions: '지시',
      },
    });

    expect(formValuesFromCharacter(character)).toEqual({
      name: '예시 캐릭터',
      description: '설명',
      personality: '성격',
      scenario: '시나리오',
      greeting: '첫 인사',
      alternateGreetings: [
        { key: 0, value: '대체 A' },
        { key: 1, value: '대체 B' },
      ],
      exampleDialogs: [{ key: 0, value: '예시 대화 1' }],
      systemPrompt: '시스템',
      postHistoryInstructions: '지시',
      lang: 'ja',
    });
  });

  it('nextListKey는 가장 큰 key + 1이다 (빈 목록은 0, 삭제로 빈 번호가 있어도 겹치지 않는다)', () => {
    expect(nextListKey([])).toBe(0);
    expect(nextListKey(items('a', 'b', 'c'))).toBe(3);
    expect(nextListKey([{ key: 0, value: 'a' }, { key: 5, value: 'b' }])).toBe(6);
  });
});

describe('요청 변환', () => {
  it('toCreateRequest는 이름과 버전 내용만 담고 목록 항목의 key는 보내지 않는다', () => {
    const values = sample({
      description: '설명',
      alternateGreetings: items('대체 A', '대체 B'),
      exampleDialogs: items('예시 대화'),
      lang: 'en',
    });

    const request = toCreateRequest(values);

    expect(request).toEqual({
      name: '예시 이름',
      description: '설명',
      personality: '',
      scenario: '',
      greeting: '',
      alternateGreetings: ['대체 A', '대체 B'],
      exampleDialogs: ['예시 대화'],
      systemPrompt: '',
      postHistoryInstructions: '',
      lang: 'en',
    });
    expect(CreateCharacterRequestSchema.safeParse(request).success).toBe(true);
  });

  it('toPublishRequest는 baseVersionNo와 모든 내용 필드를 담고 이름은 담지 않는다', () => {
    const request = toPublishRequest(sample({ description: '설명', lang: 'ja' }), 3);

    expect(request).toEqual({
      baseVersionNo: 3,
      description: '설명',
      personality: '',
      scenario: '',
      greeting: '',
      alternateGreetings: [],
      exampleDialogs: [],
      systemPrompt: '',
      postHistoryInstructions: '',
      lang: 'ja',
    });
    expect(request).not.toHaveProperty('name');
    expect(PublishCharacterVersionRequestSchema.safeParse(request).success).toBe(true);
  });
});

describe('변경 감지', () => {
  const baseline = sample({ description: '설명', alternateGreetings: items('대체 A'), exampleDialogs: items('예시') });

  it('같은 값이면 어떤 변경도 아니다', () => {
    const same = { ...baseline };
    expect(isContentDirty(same, baseline)).toBe(false);
    expect(isNameDirty(same, baseline)).toBe(false);
    expect(isFormDirty(same, baseline)).toBe(false);
  });

  it('목록 항목의 key만 다르고 값이 같으면 변경이 아니다', () => {
    const rekeyed = { ...baseline, alternateGreetings: [{ key: 7, value: '대체 A' }] };
    expect(isContentDirty(rekeyed, baseline)).toBe(false);
  });

  it('이름만 바꾸면 이름 변경이고 내용 변경은 아니다', () => {
    const renamed = { ...baseline, name: '바뀐 이름' };
    expect(isNameDirty(renamed, baseline)).toBe(true);
    expect(isContentDirty(renamed, baseline)).toBe(false);
    expect(isFormDirty(renamed, baseline)).toBe(true);
  });

  it('이름 앞뒤 공백만 바꾼 것은 변경이 아니다 (서버가 trim한다)', () => {
    const padded = { ...baseline, name: '  예시 이름  ' };
    expect(isNameDirty(padded, baseline)).toBe(false);
    expect(isFormDirty(padded, baseline)).toBe(false);
  });

  it('내용 필드(스칼라, 언어, 목록 편집/추가/삭제)를 바꾸면 내용 변경이다', () => {
    const changes: readonly Partial<CharacterFormValues>[] = [
      { description: '바뀐 설명' },
      { personality: '성격' },
      { scenario: '시나리오' },
      { greeting: '인사' },
      { systemPrompt: '시스템' },
      { postHistoryInstructions: '지시' },
      { lang: 'en' },
      { alternateGreetings: items('대체 A 수정') },
      { alternateGreetings: [...baseline.alternateGreetings, { key: 1, value: '추가' }] },
      { alternateGreetings: [] },
      { exampleDialogs: items('예시', '추가') },
    ];
    for (const change of changes) {
      const next = { ...baseline, ...change };
      expect(isContentDirty(next, baseline), JSON.stringify(change)).toBe(true);
      expect(isNameDirty(next, baseline), JSON.stringify(change)).toBe(false);
      expect(isFormDirty(next, baseline), JSON.stringify(change)).toBe(true);
    }
  });

  it('값을 바꿨다가 원래대로 돌리면 변경이 아니다', () => {
    const edited = { ...baseline, description: '임시' };
    const restored = { ...edited, description: '설명' };
    expect(isFormDirty(edited, baseline)).toBe(true);
    expect(isFormDirty(restored, baseline)).toBe(false);
  });
});

describe('토큰 추정 요청 본문', () => {
  it('블록 ①의 다섯 필드만 담고 (첫 인사/대체 인사/대화 기록 뒤 지시/이름/언어 제외) 목록은 문자열 배열이다', () => {
    const payload = tokenEstimatePayload(
      sample({
        systemPrompt: '시스템',
        description: '설명',
        personality: '성격',
        scenario: '시나리오',
        greeting: '첫 인사는 세지 않는다',
        postHistoryInstructions: '지시도 세지 않는다',
        exampleDialogs: items('예시 1', '예시 2'),
      }),
    );

    expect(payload).toEqual({
      systemPrompt: '시스템',
      description: '설명',
      personality: '성격',
      scenario: '시나리오',
      exampleDialogs: ['예시 1', '예시 2'],
    });
    expect(Object.keys(payload).sort()).toEqual(['description', 'exampleDialogs', 'personality', 'scenario', 'systemPrompt']);
  });

  it('공백뿐인 예시 대화 항목은 뺀다', () => {
    const payload = tokenEstimatePayload(sample({ exampleDialogs: items('예시', '   ', '\n\t', '') }));
    expect(payload.exampleDialogs).toEqual(['예시']);
  });

  it('세는 필드가 모두 비어 있을 때만 "비어 있음"이다 (이름, 첫 인사, 공백뿐인 예시 대화는 세지 않는다)', () => {
    expect(isTokenEstimatePayloadEmpty(tokenEstimatePayload(emptyFormValues()))).toBe(true);
    expect(isTokenEstimatePayloadEmpty(tokenEstimatePayload(sample({ greeting: '인사', exampleDialogs: items('  ') })))).toBe(true);
    for (const change of [
      { systemPrompt: 'a' },
      { description: 'a' },
      { personality: 'a' },
      { scenario: 'a' },
      { exampleDialogs: items('a') },
    ] satisfies readonly Partial<CharacterFormValues>[]) {
      expect(isTokenEstimatePayloadEmpty(tokenEstimatePayload(sample(change))), JSON.stringify(change)).toBe(false);
    }
  });
});

describe('서버/로컬 검증 경로 -> 폼 오류', () => {
  const values = sample({ alternateGreetings: [{ key: 4, value: 'a' }, { key: 9, value: 'b' }, { key: 11, value: 'c' }], exampleDialogs: items('x') });
  const FALLBACK = '저장하지 못했습니다.';

  it('빈 오류에는 어떤 오류도 없다', () => {
    expect(hasAnyError(emptyErrors())).toBe(false);
  });

  it('필드 경로(name, description, lang, systemPrompt)는 해당 필드 오류가 된다', () => {
    const errors = editorErrorsFromPaths(
      new Map([
        ['name', '이름 오류'],
        ['description', '설명 오류'],
        ['lang', '언어 오류'],
        ['systemPrompt', '시스템 오류'],
      ]),
      values,
      FALLBACK,
    );

    expect(errors.fields).toEqual({ name: '이름 오류', description: '설명 오류', lang: '언어 오류', systemPrompt: '시스템 오류' });
    expect(errors.form).toBeUndefined();
    expect(hasAnyError(errors)).toBe(true);
  });

  it('alternateGreetings.2는 그 순간의 3번째 항목(key 11)에 붙는다 (index가 아니라 key)', () => {
    const errors = editorErrorsFromPaths(new Map([['alternateGreetings.2', '항목 오류']]), values, FALLBACK);

    expect([...errors.lists.alternateGreetings.items.entries()]).toEqual([[11, '항목 오류']]);
    expect(errors.lists.alternateGreetings.list).toBeUndefined();
    expect(errors.lists.exampleDialogs.items.size).toBe(0);
    expect(errors.form).toBeUndefined();
  });

  it('exampleDialogs.0은 예시 대화의 첫 항목 오류이다', () => {
    const errors = editorErrorsFromPaths(new Map([['exampleDialogs.0', '예시 오류']]), values, FALLBACK);
    expect([...errors.lists.exampleDialogs.items.entries()]).toEqual([[0, '예시 오류']]);
  });

  it('alternateGreetings(항목 없음)는 목록 전체 오류이고, 범위를 벗어난 index도 목록 전체 오류가 된다', () => {
    const whole = editorErrorsFromPaths(new Map([['alternateGreetings', '개수 오류']]), values, FALLBACK);
    expect(whole.lists.alternateGreetings.list).toBe('개수 오류');
    expect(whole.lists.alternateGreetings.items.size).toBe(0);

    const outOfRange = editorErrorsFromPaths(new Map([['alternateGreetings.9', '범위 밖']]), values, FALLBACK);
    expect(outOfRange.lists.alternateGreetings.list).toBe('범위 밖');
    expect(outOfRange.lists.alternateGreetings.items.size).toBe(0);
  });

  it('루트(빈 경로), 알 수 없는 경로, 깊은 경로는 form 오류(fallback)로 모은다', () => {
    for (const path of ['', 'creatorNotes', 'name.extra', 'alternateGreetings.1.extra']) {
      const errors = editorErrorsFromPaths(new Map([[path, '무엇']]), values, FALLBACK);
      expect(errors.form, path).toBe(FALLBACK);
    }
  });

  it('숫자가 아닌 항목 경로(alternateGreetings.x)는 목록 전체 오류로 본다', () => {
    const errors = editorErrorsFromPaths(new Map([['alternateGreetings.x', '이상한 경로']]), values, FALLBACK);
    expect(errors.lists.alternateGreetings.list).toBe('이상한 경로');
    expect(errors.form).toBeUndefined();
  });

  it('여러 경로가 섞여도 각각 제자리에 놓인다', () => {
    const errors = editorErrorsFromPaths(
      new Map([
        ['name', '이름 오류'],
        ['alternateGreetings.1', '항목 오류'],
        ['', '루트 오류'],
      ]),
      values,
      FALLBACK,
    );

    expect(errors.fields.name).toBe('이름 오류');
    expect([...errors.lists.alternateGreetings.items.entries()]).toEqual([[9, '항목 오류']]);
    expect(errors.form).toBe(FALLBACK);
  });

  it('withoutFieldError는 해당 필드 오류만 지우고 나머지는 그대로 둔다 (오류가 없으면 같은 객체)', () => {
    const errors = editorErrorsFromPaths(
      new Map([
        ['name', '이름 오류'],
        ['description', '설명 오류'],
      ]),
      values,
      FALLBACK,
    );

    const cleared = withoutFieldError(errors, 'name');

    expect(cleared.fields).toEqual({ description: '설명 오류' });
    expect(withoutFieldError(cleared, 'name')).toBe(cleared);
  });

  it('withoutListErrors: 항목을 고치면 그 항목 오류만, 추가/삭제면 목록 전체 오류도 지운다', () => {
    const errors = editorErrorsFromPaths(
      new Map([
        ['alternateGreetings', '목록 오류'],
        ['alternateGreetings.0', '항목 0'],
        ['alternateGreetings.1', '항목 1'],
      ]),
      values,
      FALLBACK,
    );

    const edited = withoutListErrors(errors, 'alternateGreetings', { itemKey: 4, clearList: false });
    expect(edited.lists.alternateGreetings.list).toBe('목록 오류');
    expect([...edited.lists.alternateGreetings.items.keys()]).toEqual([9]);

    const removed = withoutListErrors(errors, 'alternateGreetings', { itemKey: 9, clearList: true });
    expect(removed.lists.alternateGreetings.list).toBeUndefined();
    expect([...removed.lists.alternateGreetings.items.keys()]).toEqual([4]);

    const added = withoutListErrors(errors, 'alternateGreetings', { itemKey: 99, clearList: true });
    expect(added.lists.alternateGreetings.list).toBeUndefined();
    expect(added.lists.alternateGreetings.items.size).toBe(2);

    // 지울 것이 없으면 같은 객체
    expect(withoutListErrors(emptyErrors(), 'exampleDialogs', { itemKey: 0, clearList: true })).toEqual(emptyErrors());
    expect(withoutListErrors(edited, 'alternateGreetings', { itemKey: 4, clearList: false })).toBe(edited);
  });
});
