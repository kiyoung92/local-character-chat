import { v4 as uuidv4 } from 'uuid';
import { describe, expect, it } from 'vitest';

import {
  CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT,
  CHARACTER_DEFINITION_TOKEN_BUDGET,
  CHARACTER_DESCRIPTION_MAX_LENGTH,
  CHARACTER_DESCRIPTION_PREVIEW_LENGTH,
  CHARACTER_EXAMPLE_DIALOGS_MAX_COUNT,
  CHARACTER_LIST_ENTRY_MAX_LENGTH,
  CHARACTER_NAME_MAX_LENGTH,
  CHARACTER_POST_HISTORY_MAX_LENGTH,
  CHARACTER_TEXT_MAX_LENGTH,
  CharacterListResponseSchema,
  CharacterSchema,
  CharacterSummarySchema,
  CharacterTokenEstimateRequestSchema,
  CharacterTokenEstimateSchema,
  CharacterVersionSchema,
  CreateCharacterRequestSchema,
  PublishCharacterVersionRequestSchema,
  UpdateCharacterRequestSchema,
} from '../src/index.js';

// 캐릭터 API 계약 (AC1, AC6, AC7, AC11): 필드 한도, 기본값, strict 객체, NUL/짝 없는 서로게이트, 목록 항목 규칙, 응답 형식

const DISALLOWED = '사용할 수 없는 문자가 포함되어 있습니다.';

const content = {
  description: '예시 설명',
  personality: '예시 성격',
  scenario: '예시 시나리오',
  greeting: '예시 첫 인사',
  alternateGreetings: ['예시 대체 인사'],
  exampleDialogs: ['{{user}}: 안녕\n{{char}}: 안녕하세요'],
  systemPrompt: '예시 시스템 프롬프트',
  postHistoryInstructions: '예시 지시',
  lang: 'en',
};

function pathsOf(result: { readonly error?: { readonly issues: readonly { readonly path: readonly PropertyKey[] }[] } }): string[] {
  return (result.error?.issues ?? []).map((issue) => issue.path.map(String).join('.'));
}

describe('상수', () => {
  it('설계 결정(Q3 a)의 한도와 같다', () => {
    expect(CHARACTER_NAME_MAX_LENGTH).toBe(80);
    expect(CHARACTER_DESCRIPTION_MAX_LENGTH).toBe(20_000);
    expect(CHARACTER_TEXT_MAX_LENGTH).toBe(10_000);
    expect(CHARACTER_POST_HISTORY_MAX_LENGTH).toBe(5_000);
    expect(CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT).toBe(20);
    expect(CHARACTER_EXAMPLE_DIALOGS_MAX_COUNT).toBe(30);
    expect(CHARACTER_LIST_ENTRY_MAX_LENGTH).toBe(10_000);
    expect(CHARACTER_DEFINITION_TOKEN_BUDGET).toBe(3_000);
    expect(CHARACTER_DESCRIPTION_PREVIEW_LENGTH).toBe(200);
  });
});

describe('CreateCharacterRequestSchema', () => {
  it('이름만 주면 나머지는 빈 값, lang은 ko가 된다 (AC1)', () => {
    expect(CreateCharacterRequestSchema.parse({ name: '예시 캐릭터' })).toEqual({
      name: '예시 캐릭터',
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

  it('모든 필드를 주면 그대로 통과한다', () => {
    expect(CreateCharacterRequestSchema.parse({ name: '예시', ...content })).toEqual({ name: '예시', ...content });
  });

  it('이름의 앞뒤 공백은 제거되고 내부 공백은 유지된다', () => {
    expect(CreateCharacterRequestSchema.parse({ name: '  예시  이름 \n' }).name).toBe('예시  이름');
  });

  it.each([
    ['빈 문자열', ''],
    ['공백만', '   '],
    ['개행/탭만', '\n\t '],
  ])('이름이 %s이면 "이름을 입력하세요."로 거부한다 (path name)', (_label, name) => {
    const result = CreateCharacterRequestSchema.safeParse({ name });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ path: ['name'], message: '이름을 입력하세요.' }]);
  });

  it('이름이 없거나 문자열이 아니면 거부한다 (path name)', () => {
    for (const input of [{}, { name: 1 }, { name: null }]) {
      const result = CreateCharacterRequestSchema.safeParse(input);
      expect(result.success, JSON.stringify(input)).toBe(false);
      expect(pathsOf(result)).toEqual(['name']);
    }
  });

  it('이름은 80자까지 허용하고 81자부터 거부한다 (trim 후 길이)', () => {
    expect(CreateCharacterRequestSchema.safeParse({ name: 'a'.repeat(80) }).success).toBe(true);
    expect(CreateCharacterRequestSchema.safeParse({ name: ` ${'a'.repeat(80)} ` }).success).toBe(true);

    const over = CreateCharacterRequestSchema.safeParse({ name: 'a'.repeat(81) });
    expect(over.error?.issues).toMatchObject([{ path: ['name'], message: '이름은 80자 이하로 입력하세요.' }]);
  });

  it('이름에 NUL 또는 짝 없는 서로게이트가 있으면 거부한다', () => {
    for (const name of ['a\u0000b', '\u0000', '예시\ud800', '\udc00x']) {
      const result = CreateCharacterRequestSchema.safeParse({ name });
      expect(result.success, JSON.stringify(name)).toBe(false);
      expect(result.error?.issues).toMatchObject([{ path: ['name'], message: DISALLOWED }]);
    }
  });

  it('올바른 서로게이트 쌍(이모지)은 허용한다', () => {
    expect(CreateCharacterRequestSchema.safeParse({ name: '예시😀', description: '😀'.repeat(3) }).success).toBe(true);
  });

  describe.each([
    ['description', '설명', CHARACTER_DESCRIPTION_MAX_LENGTH],
    ['personality', '성격', CHARACTER_TEXT_MAX_LENGTH],
    ['scenario', '시나리오', CHARACTER_TEXT_MAX_LENGTH],
    ['greeting', '첫 인사', CHARACTER_TEXT_MAX_LENGTH],
    ['systemPrompt', '시스템 프롬프트', CHARACTER_TEXT_MAX_LENGTH],
    ['postHistoryInstructions', '대화 기록 뒤 지시', CHARACTER_POST_HISTORY_MAX_LENGTH],
  ] as const)('%s 필드 (%s)', (field, label, max) => {
    it(`정확히 ${String(max)}자까지 허용하고 ${String(max + 1)}자부터 거부한다`, () => {
      expect(CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: 'x'.repeat(max) }).success).toBe(true);

      const over = CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: 'x'.repeat(max + 1) });
      expect(over.success).toBe(false);
      expect(over.error?.issues).toHaveLength(1);
      expect(over.error?.issues[0]?.path).toEqual([field]);
      expect(over.error?.issues[0]?.message).toMatch(new RegExp(`^${label}(은|는) ${String(max)}자 이하로 입력하세요\\.$`));
    });

    it('trim하지 않고 앞뒤 공백/줄바꿈을 보존한다', () => {
      expect(CreateCharacterRequestSchema.parse({ name: 'a', [field]: '  앞뒤\n공백 \n' })[field]).toBe('  앞뒤\n공백 \n');
    });

    it('문자열이 아니면 "문자열이어야 합니다."로 거부한다', () => {
      const result = CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: 3 });
      expect(result.success).toBe(false);
      expect(pathsOf(result)).toEqual([field]);
      expect(result.error?.issues[0]?.message).toMatch(/문자열이어야 합니다\.$/);
    });

    it('NUL과 짝 없는 서로게이트를 거부한다', () => {
      for (const value of ['a\u0000b', 'a\ud83d', '\ude00']) {
        const result = CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: value });
        expect(result.success, JSON.stringify(value)).toBe(false);
        expect(result.error?.issues).toMatchObject([{ path: [field], message: DISALLOWED }]);
      }
    });

    it('NUL이 아닌 제어 문자(개행, 탭)는 허용한다', () => {
      expect(CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: '줄1\n줄2\t끝' }).success).toBe(true);
    });
  });

  it('정확한 한글 메시지 (한도 초과)', () => {
    const result = CreateCharacterRequestSchema.safeParse({
      name: 'a',
      description: 'x'.repeat(20_001),
      personality: 'x'.repeat(10_001),
      postHistoryInstructions: 'x'.repeat(5_001),
    });
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([
      '설명은 20000자 이하로 입력하세요.',
      '성격은 10000자 이하로 입력하세요.',
      '대화 기록 뒤 지시는 5000자 이하로 입력하세요.',
    ]);
  });

  describe.each([
    ['alternateGreetings', CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT, '대체 인사는 최대 20개까지 추가할 수 있습니다.'],
    ['exampleDialogs', CHARACTER_EXAMPLE_DIALOGS_MAX_COUNT, '예시 대화는 최대 30개까지 추가할 수 있습니다.'],
  ] as const)('%s 목록', (field, maxCount, tooManyMessage) => {
    it(`정확히 ${String(maxCount)}개까지 허용하고 ${String(maxCount + 1)}개부터 거부한다 (path ${field})`, () => {
      const entries = (count: number) => Array.from({ length: count }, (_unused, index) => `항목 ${String(index)}`);
      expect(CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: entries(maxCount) }).success).toBe(true);

      const over = CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: entries(maxCount + 1) });
      expect(over.success).toBe(false);
      expect(over.error?.issues).toMatchObject([{ path: [field], message: tooManyMessage }]);
    });

    it('항목 하나는 10000자까지 허용하고 초과하면 항목 경로로 거부한다', () => {
      expect(CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: ['x'.repeat(10_000)] }).success).toBe(true);

      const over = CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: ['ok', 'x'.repeat(10_001)] });
      expect(over.error?.issues).toMatchObject([{ path: [field, 1], message: '각 항목은 10000자 이하로 입력하세요.' }]);
    });

    it('공백만 있는 항목은 항목 경로로 거부한다 (예: alternateGreetings.2)', () => {
      for (const blank of ['', '   ', '\n\t']) {
        const result = CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: ['가', '나', blank] });
        expect(result.success, JSON.stringify(blank)).toBe(false);
        expect(result.error?.issues).toMatchObject([{ path: [field, 2], message: '내용을 입력하거나 이 항목을 삭제하세요.' }]);
        expect(pathsOf(result)).toEqual([`${field}.2`]);
      }
    });

    it('항목의 앞뒤 공백은 보존한다 (trim하지 않음)', () => {
      expect(CreateCharacterRequestSchema.parse({ name: 'a', [field]: ['  가\n'] })[field]).toEqual(['  가\n']);
    });

    it('항목에 NUL 또는 짝 없는 서로게이트가 있으면 항목 경로로 거부한다', () => {
      for (const value of ['a\u0000', 'b\ud800']) {
        const result = CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: ['ok', value] });
        expect(result.success, JSON.stringify(value)).toBe(false);
        expect(result.error?.issues).toMatchObject([{ path: [field, 1], message: DISALLOWED }]);
      }
    });

    it('배열이 아니거나 항목이 문자열이 아니면 거부한다', () => {
      const notArray = CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: 'text' });
      expect(notArray.error?.issues).toHaveLength(1);
      expect(notArray.error?.issues[0]?.path).toEqual([field]);
      expect(notArray.error?.issues[0]?.message).toMatch(/문자열 목록이어야 합니다\.$/);

      const notString = CreateCharacterRequestSchema.safeParse({ name: 'a', [field]: ['ok', 3] });
      expect(notString.error?.issues).toMatchObject([{ path: [field, 1], message: '각 항목은 문자열이어야 합니다.' }]);
    });
  });

  it('lang은 ko/en/ja만 허용하고 기본은 ko다 (AC17)', () => {
    for (const lang of ['ko', 'en', 'ja']) {
      expect(CreateCharacterRequestSchema.parse({ name: 'a', lang }).lang).toBe(lang);
    }
    for (const lang of ['fr', 'KO', '', null, 1]) {
      const result = CreateCharacterRequestSchema.safeParse({ name: 'a', lang });
      expect(result.success, String(lang)).toBe(false);
      expect(result.error?.issues).toMatchObject([{ path: ['lang'], message: '언어는 한국어, English, 日本語 중에서 선택하세요.' }]);
    }
  });

  it.each(['creatorNotes', 'sourceCard', 'tags', 'visibility', 'avatar', 'currentVersionId', 'promptHash', 'ownerId'])(
    '알 수 없는 키 %s는 객체 수준(path 빈 값) unrecognized_keys로 거부한다 (AC11)',
    (key) => {
      const result = CreateCharacterRequestSchema.safeParse({ name: 'a', [key]: 'x' });

      expect(result.success).toBe(false);
      expect(result.error?.issues).toHaveLength(1);
      expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
      expect(result.error?.issues[0]?.path).toEqual([]);
    },
  );

  it('객체가 아니면 거부한다', () => {
    expect(CreateCharacterRequestSchema.safeParse(null).success).toBe(false);
    expect(CreateCharacterRequestSchema.safeParse('name').success).toBe(false);
    expect(CreateCharacterRequestSchema.safeParse([]).success).toBe(false);
  });

  it('여러 필드가 동시에 잘못되면 이슈가 필드별로 모두 나온다', () => {
    const result = CreateCharacterRequestSchema.safeParse({ name: ' ', description: 3, lang: 'xx', alternateGreetings: [' '] });

    expect(pathsOf(result).sort()).toEqual(['alternateGreetings.0', 'description', 'lang', 'name']);
  });

  it('최악 크기의 유효한 본문(모든 필드가 한도)을 받아들인다', () => {
    const worst = {
      name: 'n'.repeat(80),
      description: 'd'.repeat(20_000),
      personality: 'p'.repeat(10_000),
      scenario: 's'.repeat(10_000),
      greeting: 'g'.repeat(10_000),
      alternateGreetings: Array.from({ length: 20 }, () => 'a'.repeat(10_000)),
      exampleDialogs: Array.from({ length: 30 }, () => 'e'.repeat(10_000)),
      systemPrompt: 'y'.repeat(10_000),
      postHistoryInstructions: 'h'.repeat(5_000),
      lang: 'ja',
    };
    expect(CreateCharacterRequestSchema.safeParse(worst).success).toBe(true);
  });
});

describe('UpdateCharacterRequestSchema (이름만)', () => {
  it('이름을 trim해서 통과시킨다 (AC7)', () => {
    expect(UpdateCharacterRequestSchema.parse({ name: ' 새 이름 ' })).toEqual({ name: '새 이름' });
  });

  it('빈 객체와 undefined 값은 "변경할 항목이 없습니다."로 거부한다', () => {
    for (const input of [{}, { name: undefined }]) {
      const result = UpdateCharacterRequestSchema.safeParse(input);
      expect(result.success).toBe(false);
      expect(result.error?.issues).toMatchObject([{ message: '변경할 항목이 없습니다.' }]);
    }
  });

  it.each(['description', 'personality', 'scenario', 'greeting', 'alternateGreetings', 'exampleDialogs', 'systemPrompt', 'postHistoryInstructions', 'lang', 'baseVersionNo', 'versionNo', 'visibility'])(
    '버전 필드 %s를 보내면 알 수 없는 키로 거부한다',
    (key) => {
      const result = UpdateCharacterRequestSchema.safeParse({ name: 'a', [key]: 'x' });

      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
    },
  );

  it('공백 이름, 81자, NUL 이름은 거부하고 경계 80자는 허용한다', () => {
    expect(UpdateCharacterRequestSchema.safeParse({ name: '  ' }).error?.issues).toMatchObject([{ path: ['name'], message: '이름을 입력하세요.' }]);
    expect(UpdateCharacterRequestSchema.safeParse({ name: 'a'.repeat(81) }).success).toBe(false);
    expect(UpdateCharacterRequestSchema.safeParse({ name: 'a'.repeat(80) }).success).toBe(true);
    expect(UpdateCharacterRequestSchema.safeParse({ name: 'a\u0000' }).error?.issues).toMatchObject([{ path: ['name'], message: DISALLOWED }]);
    expect(UpdateCharacterRequestSchema.safeParse({ name: 'a\ud800' }).error?.issues).toMatchObject([{ path: ['name'], message: DISALLOWED }]);
  });
});

describe('PublishCharacterVersionRequestSchema', () => {
  const valid = { baseVersionNo: 1, ...content };

  it('유효한 본문을 그대로 통과시킨다 (AC3)', () => {
    expect(PublishCharacterVersionRequestSchema.parse(valid)).toEqual(valid);
  });

  it.each([
    ['누락', undefined],
    ['0', 0],
    ['음수', -1],
    ['소수', 1.5],
    ['문자열', '1'],
    ['null', null],
    ['NaN 대체(문자열)', 'NaN'],
  ])('baseVersionNo가 %s이면 "기준 버전 번호가 필요합니다."로 거부한다 (AC6, path baseVersionNo)', (_label, baseVersionNo) => {
    const rest = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== 'baseVersionNo'));
    const input = baseVersionNo === undefined ? rest : { ...rest, baseVersionNo };

    const result = PublishCharacterVersionRequestSchema.safeParse(input);

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ path: ['baseVersionNo'], message: '기준 버전 번호가 필요합니다.' }]);
  });

  it.each(['description', 'personality', 'scenario', 'greeting', 'alternateGreetings', 'exampleDialogs', 'systemPrompt', 'postHistoryInstructions', 'lang'])(
    '내용 필드 %s는 필수다 (부분 갱신 없음)',
    (field) => {
      const input = Object.fromEntries(Object.entries(valid).filter(([key]) => key !== field));

      const result = PublishCharacterVersionRequestSchema.safeParse(input);

      expect(result.success).toBe(false);
      expect(pathsOf(result)).toEqual([field]);
    },
  );

  it('이름(name)을 보내면 알 수 없는 키로 거부한다', () => {
    const result = PublishCharacterVersionRequestSchema.safeParse({ ...valid, name: '예시' });

    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  it.each(['creatorNotes', 'sourceCard', 'tags', 'visibility', 'avatar'])('알 수 없는 키 %s를 거부한다', (key) => {
    const result = PublishCharacterVersionRequestSchema.safeParse({ ...valid, [key]: 1 });

    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
  });

  it('내용 필드 한도는 생성과 같다 (한도 초과, 목록 항목 경로)', () => {
    const result = PublishCharacterVersionRequestSchema.safeParse({
      ...valid,
      description: 'x'.repeat(20_001),
      alternateGreetings: ['가', '나', ' '],
      lang: 'xx',
    });

    expect(pathsOf(result).sort()).toEqual(['alternateGreetings.2', 'description', 'lang']);
  });

  it('NUL을 내용 어디에 넣어도 거부한다', () => {
    const result = PublishCharacterVersionRequestSchema.safeParse({ ...valid, exampleDialogs: ['ok', 'a\u0000'], systemPrompt: '\u0000' });

    expect(pathsOf(result).sort()).toEqual(['exampleDialogs.1', 'systemPrompt']);
  });
});

describe('CharacterTokenEstimateRequestSchema', () => {
  it('빈 객체는 모든 필드가 기본값으로 채워진다', () => {
    expect(CharacterTokenEstimateRequestSchema.parse({})).toEqual({
      systemPrompt: '',
      description: '',
      personality: '',
      scenario: '',
      exampleDialogs: [],
    });
  });

  it('블록 ①에 들어가는 5개 필드만 받는다', () => {
    const body = { systemPrompt: 'a', description: 'b', personality: 'c', scenario: 'd', exampleDialogs: ['e'] };
    expect(CharacterTokenEstimateRequestSchema.parse(body)).toEqual(body);
  });

  it.each(['greeting', 'alternateGreetings', 'postHistoryInstructions', 'name', 'lang', 'baseVersionNo'])(
    '%s를 보내면 알 수 없는 키로 거부한다 (T1)',
    (key) => {
      const result = CharacterTokenEstimateRequestSchema.safeParse({ [key]: 'x' });

      expect(result.success).toBe(false);
      expect(result.error?.issues).toHaveLength(1);
      expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
      expect(result.error?.issues[0]?.path).toEqual([]);
    },
  );

  it('필드 한도와 NUL 규칙은 편집 폼과 같다', () => {
    const result = CharacterTokenEstimateRequestSchema.safeParse({
      description: 'x'.repeat(20_001),
      exampleDialogs: [' ', 'a\u0000'],
    });

    expect(pathsOf(result).sort()).toEqual(['description', 'exampleDialogs.0', 'exampleDialogs.1']);
  });
});

describe('응답 스키마', () => {
  const version = {
    id: uuidv4(),
    versionNo: 1,
    lang: 'ko',
    description: '',
    personality: '',
    scenario: '',
    greeting: '',
    alternateGreetings: [],
    exampleDialogs: [],
    systemPrompt: '',
    postHistoryInstructions: '',
    createdAt: '2026-01-02T03:04:05.678Z',
  };
  const character = {
    id: uuidv4(),
    name: '예시',
    sessionCount: 0,
    createdAt: '2026-01-02T03:04:05.678Z',
    updatedAt: '2026-01-02T03:04:05.678+09:00',
    currentVersion: version,
  };

  it('유효한 CharacterVersion과 Character를 통과시킨다', () => {
    expect(CharacterVersionSchema.parse(version)).toEqual(version);
    expect(CharacterSchema.parse(character)).toEqual(character);
  });

  it.each([
    ['id가 UUID가 아님', { id: 'x' }],
    ['versionNo가 0', { versionNo: 0 }],
    ['versionNo가 소수', { versionNo: 1.5 }],
    ['lang이 허용 값이 아님', { lang: 'fr' }],
    ['alternateGreetings가 문자열 배열이 아님', { alternateGreetings: [1] }],
    ['createdAt이 시간대 없는 시각', { createdAt: '2026-01-02T03:04:05' }],
  ])('버전의 %s이면 거부한다', (_label, override) => {
    expect(CharacterVersionSchema.safeParse({ ...version, ...override }).success).toBe(false);
  });

  it.each([
    ['sessionCount가 음수', { sessionCount: -1 }],
    ['sessionCount가 소수', { sessionCount: 0.5 }],
    ['currentVersion 누락', { currentVersion: undefined }],
    ['id가 UUID가 아님', { id: 'x' }],
  ])('캐릭터의 %s이면 거부한다', (_label, override) => {
    expect(CharacterSchema.safeParse({ ...character, ...override }).success).toBe(false);
  });

  it('응답 스키마는 promptHash, creatorNotes, sourceCard, visibility를 출력에 싣지 않는다', () => {
    const parsed = CharacterVersionSchema.parse({ ...version, promptHash: 'x', creatorNotes: 'x', sourceCard: 'x', visibility: 'x' });

    expect(Object.keys(parsed).sort()).toEqual(Object.keys(version).sort());
  });

  it('CharacterSummary와 목록 응답', () => {
    const summary = {
      id: uuidv4(),
      name: '예시',
      descriptionPreview: '',
      lang: 'ja',
      versionNo: 3,
      updatedAt: '2026-01-02T03:04:05.678Z',
    };

    expect(CharacterSummarySchema.parse(summary)).toEqual(summary);
    expect(CharacterListResponseSchema.parse({ items: [] })).toEqual({ items: [] });
    expect(CharacterListResponseSchema.parse({ items: [summary] }).items).toHaveLength(1);
    expect(CharacterListResponseSchema.safeParse({}).success).toBe(false);
    expect(CharacterSummarySchema.safeParse({ ...summary, versionNo: 0 }).success).toBe(false);
    expect(CharacterSummarySchema.safeParse({ ...summary, lang: 'xx' }).success).toBe(false);
  });

  it('CharacterTokenEstimate: tokenizer는 문자열 또는 null, method는 tokenizer/heuristic', () => {
    expect(CharacterTokenEstimateSchema.parse({ tokens: 0, method: 'heuristic', tokenizer: null, budget: 3000 })).toEqual({
      tokens: 0,
      method: 'heuristic',
      tokenizer: null,
      budget: 3000,
    });
    expect(CharacterTokenEstimateSchema.safeParse({ tokens: 10, method: 'tokenizer', tokenizer: 'example/tokenizer', budget: 3000 }).success).toBe(true);
    expect(CharacterTokenEstimateSchema.safeParse({ tokens: -1, method: 'tokenizer', tokenizer: null, budget: 3000 }).success).toBe(false);
    expect(CharacterTokenEstimateSchema.safeParse({ tokens: 1.5, method: 'tokenizer', tokenizer: null, budget: 3000 }).success).toBe(false);
    expect(CharacterTokenEstimateSchema.safeParse({ tokens: 1, method: 'other', tokenizer: null, budget: 3000 }).success).toBe(false);
    expect(CharacterTokenEstimateSchema.safeParse({ tokens: 1, method: 'heuristic', tokenizer: null, budget: 0 }).success).toBe(false);
  });
});
