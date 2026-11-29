import { v4 as uuidv4 } from 'uuid';
import { describe, expect, it } from 'vitest';

import {
  CreateCharacterRequestSchema,
  CreatePersonaRequestSchema,
  PERSONA_DESCRIPTION_MAX_LENGTH,
  PERSONA_NAME_MAX_LENGTH,
  PersonaListResponseSchema,
  PersonaSchema,
  UpdatePersonaRequestSchema,
} from '../src/index.js';

// 페르소나 API 계약 (AC2.3): 이름 trim/길이, 설명 길이, strict 객체, 빈 수정 거부, 응답 형식

describe('상수', () => {
  it('이름은 80자, 설명은 2000자까지다', () => {
    expect(PERSONA_NAME_MAX_LENGTH).toBe(80);
    expect(PERSONA_DESCRIPTION_MAX_LENGTH).toBe(2000);
  });
});

describe('CreatePersonaRequestSchema', () => {
  it('이름만 주면 description은 빈 문자열, isDefault는 false가 된다', () => {
    expect(CreatePersonaRequestSchema.parse({ name: '예시 페르소나' })).toEqual({
      name: '예시 페르소나',
      description: '',
      isDefault: false,
    });
  });

  it('모든 필드를 주면 그대로 통과한다', () => {
    expect(CreatePersonaRequestSchema.parse({ name: '예시', description: '설명', isDefault: true })).toEqual({
      name: '예시',
      description: '설명',
      isDefault: true,
    });
  });

  it('이름의 앞뒤 공백은 제거되고 내부 공백은 유지된다', () => {
    expect(CreatePersonaRequestSchema.parse({ name: '  예시  이름 \n' }).name).toBe('예시  이름');
  });

  it.each([
    ['빈 문자열', ''],
    ['공백만', '   '],
    ['개행/탭만', '\n\t '],
  ])('이름이 %s이면 "이름을 입력하세요."로 거부한다 (path name)', (_label, name) => {
    const result = CreatePersonaRequestSchema.safeParse({ name });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ path: ['name'], message: '이름을 입력하세요.' }]);
  });

  it('이름에 NUL(\\u0000)이 있으면 "사용할 수 없는 문자가 포함되어 있습니다."로 거부한다 (path name)', () => {
    for (const name of ['\u0000', 'a\u0000b', '예시\u0000']) {
      const result = CreatePersonaRequestSchema.safeParse({ name });

      expect(result.success, JSON.stringify(name)).toBe(false);
      expect(result.error?.issues).toMatchObject([{ path: ['name'], message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
    }
  });

  it('NUL만 있는 이름은 trim으로 지워지지 않아 빈 이름이 아니라 NUL 오류가 된다', () => {
    const result = CreatePersonaRequestSchema.safeParse({ name: ' \u0000 ' });

    expect(result.error?.issues).toMatchObject([{ path: ['name'], message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
  });

  it('이름 검사 순서는 trim, 길이, NUL이다 (81자 + NUL이면 길이 오류 다음에 NUL 오류가 나온다)', () => {
    const result = CreatePersonaRequestSchema.safeParse({ name: `${'a'.repeat(80)}\u0000` });

    expect(result.error?.issues).toMatchObject([
      { path: ['name'], message: '이름은 80자 이하로 입력하세요.' },
      { path: ['name'], message: '사용할 수 없는 문자가 포함되어 있습니다.' },
    ]);
  });

  it('설명에 NUL이 있으면 "사용할 수 없는 문자가 포함되어 있습니다."로 거부한다 (path description)', () => {
    for (const description of ['\u0000', 'a\u0000b']) {
      const result = CreatePersonaRequestSchema.safeParse({ name: 'a', description });

      expect(result.success, JSON.stringify(description)).toBe(false);
      expect(result.error?.issues).toMatchObject([{ path: ['description'], message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
    }
  });

  it('NUL이 아닌 제어 문자(개행, 탭)는 이름 내부와 설명에서 허용한다', () => {
    expect(CreatePersonaRequestSchema.safeParse({ name: 'a\tb', description: '줄1\n줄2\t끝' }).success).toBe(true);
  });

  it('이름이 없으면 거부한다 (path name)', () => {
    const result = CreatePersonaRequestSchema.safeParse({});

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['name']);
  });

  it('이름이 문자열이 아니면 거부한다', () => {
    expect(CreatePersonaRequestSchema.safeParse({ name: 1 }).success).toBe(false);
    expect(CreatePersonaRequestSchema.safeParse({ name: null }).success).toBe(false);
  });

  it('이름은 정확히 80자까지 허용하고 81자부터 거부한다', () => {
    expect(CreatePersonaRequestSchema.safeParse({ name: 'a'.repeat(80) }).success).toBe(true);

    const over = CreatePersonaRequestSchema.safeParse({ name: 'a'.repeat(81) });
    expect(over.success).toBe(false);
    expect(over.error?.issues).toMatchObject([{ path: ['name'], message: '이름은 80자 이하로 입력하세요.' }]);
  });

  it('길이는 trim 후에 센다 (공백 포함 82자라도 trim 후 80자면 통과)', () => {
    expect(CreatePersonaRequestSchema.safeParse({ name: ` ${'a'.repeat(80)} ` }).success).toBe(true);
  });

  it('설명은 정확히 2000자까지 허용하고 2001자부터 거부한다', () => {
    expect(CreatePersonaRequestSchema.safeParse({ name: 'a', description: 'b'.repeat(2000) }).success).toBe(true);

    const over = CreatePersonaRequestSchema.safeParse({ name: 'a', description: 'b'.repeat(2001) });
    expect(over.success).toBe(false);
    expect(over.error?.issues).toMatchObject([{ path: ['description'], message: '설명은 2000자 이하로 입력하세요.' }]);
  });

  it('설명은 trim하지 않는다', () => {
    expect(CreatePersonaRequestSchema.parse({ name: 'a', description: '  앞뒤 공백  ' }).description).toBe('  앞뒤 공백  ');
  });

  it('설명이 문자열이 아니면 거부한다', () => {
    const result = CreatePersonaRequestSchema.safeParse({ name: 'a', description: 3 });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ path: ['description'], message: '설명은 문자열이어야 합니다.' }]);
  });

  it('isDefault가 불리언이 아니면 거부한다', () => {
    expect(CreatePersonaRequestSchema.safeParse({ name: 'a', isDefault: 'true' }).success).toBe(false);
    expect(CreatePersonaRequestSchema.safeParse({ name: 'a', isDefault: 1 }).success).toBe(false);
  });

  it('알 수 없는 키는 거부한다 (path 빈 문자열 = 객체 수준 이슈)', () => {
    const result = CreatePersonaRequestSchema.safeParse({ name: 'a', ownerId: uuidv4() });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]?.path).toEqual([]);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  it('객체가 아니면 거부한다', () => {
    expect(CreatePersonaRequestSchema.safeParse(null).success).toBe(false);
    expect(CreatePersonaRequestSchema.safeParse('name').success).toBe(false);
    expect(CreatePersonaRequestSchema.safeParse([]).success).toBe(false);
  });
});

describe('내부 텍스트 규칙 공유 (캐릭터와 같은 NUL 규칙, 동작 변화 없음)', () => {
  it('페르소나 NUL 메시지는 캐릭터 이름 NUL 메시지와 같은 문구다', () => {
    const persona = CreatePersonaRequestSchema.safeParse({ name: 'a\u0000' });
    const character = CreateCharacterRequestSchema.safeParse({ name: 'a\u0000' });

    expect(persona.error?.issues[0]?.message).toBe('사용할 수 없는 문자가 포함되어 있습니다.');
    expect(character.error?.issues[0]?.message).toBe(persona.error?.issues[0]?.message);
  });

  it('페르소나는 NUL만 거부한다 (이번 변경으로 짝 없는 서로게이트 규칙이 추가되지 않았다)', () => {
    expect(CreatePersonaRequestSchema.safeParse({ name: 'a\ud800' }).success).toBe(true);
  });
});

describe('UpdatePersonaRequestSchema', () => {
  it.each([
    ['name', { name: ' 새 이름 ' }, { name: '새 이름' }],
    ['description', { description: '' }, { description: '' }],
    ['isDefault true', { isDefault: true }, { isDefault: true }],
    ['isDefault false', { isDefault: false }, { isDefault: false }],
  ])('%s 하나만 있어도 통과하고 생략한 키는 출력에 없다', (_label, input, expected) => {
    expect(UpdatePersonaRequestSchema.parse(input)).toEqual(expected);
  });

  it('여러 필드를 함께 바꿀 수 있다', () => {
    expect(UpdatePersonaRequestSchema.parse({ name: 'a', description: 'b', isDefault: true })).toEqual({
      name: 'a',
      description: 'b',
      isDefault: true,
    });
  });

  it('빈 객체는 "변경할 항목이 없습니다."로 거부한다', () => {
    const result = UpdatePersonaRequestSchema.safeParse({});

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ message: '변경할 항목이 없습니다.' }]);
  });

  it('값이 모두 undefined인 객체도 거부한다', () => {
    expect(UpdatePersonaRequestSchema.safeParse({ name: undefined, description: undefined, isDefault: undefined }).success).toBe(false);
  });

  it('공백뿐인 이름은 거부한다', () => {
    const result = UpdatePersonaRequestSchema.safeParse({ name: '  ' });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ path: ['name'], message: '이름을 입력하세요.' }]);
  });

  it('이름 81자와 설명 2001자는 거부하고 경계값(80, 2000)은 허용한다', () => {
    expect(UpdatePersonaRequestSchema.safeParse({ name: 'a'.repeat(80) }).success).toBe(true);
    expect(UpdatePersonaRequestSchema.safeParse({ name: 'a'.repeat(81) }).success).toBe(false);
    expect(UpdatePersonaRequestSchema.safeParse({ description: 'b'.repeat(2000) }).success).toBe(true);
    expect(UpdatePersonaRequestSchema.safeParse({ description: 'b'.repeat(2001) }).success).toBe(false);
  });

  it('수정에서도 이름에 NUL이 있으면 거부한다 (path name)', () => {
    const result = UpdatePersonaRequestSchema.safeParse({ name: 'a\u0000b' });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ path: ['name'], message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
  });

  it('수정에서도 설명에 NUL이 있으면 거부한다 (path description)', () => {
    const result = UpdatePersonaRequestSchema.safeParse({ description: 'a\u0000b' });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ path: ['description'], message: '사용할 수 없는 문자가 포함되어 있습니다.' }]);
  });

  it('수정에서 이름과 설명 모두 NUL이면 두 경로의 이슈가 모두 나온다', () => {
    const result = UpdatePersonaRequestSchema.safeParse({ name: '\u0000', description: '\u0000' });

    expect(result.error?.issues.map((issue) => issue.path[0]).sort()).toEqual(['description', 'name']);
  });

  it('알 수 없는 키는 거부한다', () => {
    const result = UpdatePersonaRequestSchema.safeParse({ name: 'a', sessionCount: 3 });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  it('isDefault가 불리언이 아니면 거부한다', () => {
    expect(UpdatePersonaRequestSchema.safeParse({ isDefault: 'yes' }).success).toBe(false);
  });
});

describe('PersonaSchema / PersonaListResponseSchema', () => {
  const persona = {
    id: uuidv4(),
    name: '예시',
    description: '',
    isDefault: false,
    sessionCount: 0,
    createdAt: '2026-01-02T03:04:05.678Z',
    updatedAt: '2026-01-02T03:04:05.678+09:00',
  };

  it('유효한 페르소나를 통과시킨다 (UTC와 오프셋 시각 모두)', () => {
    expect(PersonaSchema.parse(persona)).toEqual(persona);
  });

  it.each([
    ['id가 UUID가 아님', { id: 'not-a-uuid' }],
    ['sessionCount가 음수', { sessionCount: -1 }],
    ['sessionCount가 정수가 아님', { sessionCount: 1.5 }],
    ['createdAt이 날짜 문자열이 아님', { createdAt: 'yesterday' }],
    ['updatedAt이 시간대 없는 시각', { updatedAt: '2026-01-02T03:04:05' }],
    ['isDefault가 문자열', { isDefault: 'false' }],
  ])('%s이면 거부한다', (_label, override) => {
    expect(PersonaSchema.safeParse({ ...persona, ...override }).success).toBe(false);
  });

  it('목록 응답은 items 배열을 담고 빈 배열도 허용한다', () => {
    expect(PersonaListResponseSchema.parse({ items: [] })).toEqual({ items: [] });
    expect(PersonaListResponseSchema.parse({ items: [persona] }).items).toHaveLength(1);
  });

  it('items가 없거나 항목이 틀리면 거부한다', () => {
    expect(PersonaListResponseSchema.safeParse({}).success).toBe(false);
    expect(PersonaListResponseSchema.safeParse({ items: [{ ...persona, id: 'x' }] }).success).toBe(false);
  });
});
