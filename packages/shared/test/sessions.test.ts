import { v4 as uuidv4, v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';

import {
  CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT,
  CreateSessionRequestSchema,
  SESSION_LIST_DEFAULT_LIMIT,
  SESSION_LIST_MAX_LIMIT,
  SESSION_MESSAGES_DEFAULT_LIMIT,
  SESSION_MESSAGES_MAX_LIMIT,
  SESSION_MESSAGE_PREVIEW_LENGTH,
  SESSION_TITLE_MAX_LENGTH,
  SessionListQuerySchema,
  SessionListResponseSchema,
  SessionMessageListResponseSchema,
  SessionMessageSchema,
  SessionMessagesQuerySchema,
  SessionSchema,
  SessionSummarySchema,
  SessionTitleSchema,
  UpdateSessionRequestSchema,
} from '../src/index.js';

// 대화(세션) API 계약 (AC4, AC14, AC16, AC21): 제목 규칙, strict 요청/쿼리, 응답 형식

const CHARACTER_ID = uuidv4();
const PERSONA_ID = uuidv4();
const DISALLOWED = '사용할 수 없는 문자가 포함되어 있습니다.';

describe('상수', () => {
  it('제목 80자, 목록 limit 최대 200(기본 200), 미리보기 200자', () => {
    expect(SESSION_TITLE_MAX_LENGTH).toBe(80);
    expect(SESSION_LIST_MAX_LIMIT).toBe(200);
    expect(SESSION_LIST_DEFAULT_LIMIT).toBe(200);
    expect(SESSION_MESSAGE_PREVIEW_LENGTH).toBe(200);
  });

  it('메시지 페이지: 기본 50, 최대 200 (I6, AC18)', () => {
    expect(SESSION_MESSAGES_DEFAULT_LIMIT).toBe(50);
    expect(SESSION_MESSAGES_MAX_LIMIT).toBe(200);
  });
});

describe('SessionTitleSchema', () => {
  it('앞뒤 공백을 제거하고 내부 공백은 유지한다', () => {
    expect(SessionTitleSchema.parse('  예시  제목 \n')).toBe('예시  제목');
  });

  it('빈 문자열과 공백뿐인 문자열은 허용하고 빈 문자열이 된다 (기본 제목)', () => {
    expect(SessionTitleSchema.parse('')).toBe('');
    expect(SessionTitleSchema.parse('   \n\t')).toBe('');
  });

  it('정확히 80자까지 허용하고 81자부터 "제목은 80자 이하로 입력하세요."로 거부한다', () => {
    expect(SessionTitleSchema.safeParse('가'.repeat(80)).success).toBe(true);

    const over = SessionTitleSchema.safeParse('가'.repeat(81));
    expect(over.success).toBe(false);
    expect(over.error?.issues).toMatchObject([{ message: '제목은 80자 이하로 입력하세요.' }]);
  });

  it('길이는 trim 후에 센다', () => {
    expect(SessionTitleSchema.safeParse(` ${'a'.repeat(80)} `).success).toBe(true);
  });

  it('NUL이 있으면 거부한다 (trim으로 지워지지 않는다)', () => {
    for (const title of ['\u0000', 'a\u0000b', ' \u0000 ']) {
      const result = SessionTitleSchema.safeParse(title);
      expect(result.success, JSON.stringify(title)).toBe(false);
      expect(result.error?.issues).toMatchObject([{ message: DISALLOWED }]);
    }
  });

  it('짝 없는 서로게이트는 거부하고 온전한 서로게이트 쌍(이모지)은 허용한다', () => {
    for (const title of ['\ud800', 'a\udc00b', '\udbffA']) {
      const result = SessionTitleSchema.safeParse(title);
      expect(result.success, JSON.stringify(title)).toBe(false);
      expect(result.error?.issues).toMatchObject([{ message: DISALLOWED }]);
    }
    expect(SessionTitleSchema.safeParse('😀 제목 😀').success).toBe(true);
  });

  it('문자열이 아니면 "제목은 문자열이어야 합니다."로 거부한다', () => {
    for (const value of [1, null, undefined, {}, []]) {
      const result = SessionTitleSchema.safeParse(value);
      expect(result.success).toBe(false);
      expect(result.error?.issues).toMatchObject([{ message: '제목은 문자열이어야 합니다.' }]);
    }
  });

  it('줄바꿈과 탭은 내부에서 허용한다', () => {
    expect(SessionTitleSchema.safeParse('줄1\n줄2\t끝').success).toBe(true);
  });
});

describe('CreateSessionRequestSchema', () => {
  it('필수 필드만 주면 personaId null, greetingIndex 0이 되고 modelProfileId는 없다', () => {
    const parsed = CreateSessionRequestSchema.parse({ characterId: CHARACTER_ID, characterVersionNo: 1 });

    expect(parsed).toEqual({ characterId: CHARACTER_ID, characterVersionNo: 1, personaId: null, greetingIndex: 0 });
    expect('modelProfileId' in parsed).toBe(false);
  });

  it('모든 필드를 주면 그대로 통과한다', () => {
    const body = {
      characterId: CHARACTER_ID,
      characterVersionNo: 3,
      personaId: PERSONA_ID,
      modelProfileId: 'mistral-nemo-12b',
      greetingIndex: 2,
    };
    expect(CreateSessionRequestSchema.parse(body)).toEqual(body);
  });

  it('personaId: null을 명시해도 통과한다', () => {
    expect(CreateSessionRequestSchema.parse({ characterId: CHARACTER_ID, characterVersionNo: 1, personaId: null }).personaId).toBeNull();
  });

  it.each([
    ['characterId 누락', { characterVersionNo: 1 }, 'characterId'],
    ['characterId가 UUID 아님', { characterId: 'not-a-uuid', characterVersionNo: 1 }, 'characterId'],
    ['characterVersionNo 누락', { characterId: CHARACTER_ID }, 'characterVersionNo'],
    ['characterVersionNo 0', { characterId: CHARACTER_ID, characterVersionNo: 0 }, 'characterVersionNo'],
    ['characterVersionNo 음수', { characterId: CHARACTER_ID, characterVersionNo: -1 }, 'characterVersionNo'],
    ['characterVersionNo 소수', { characterId: CHARACTER_ID, characterVersionNo: 1.5 }, 'characterVersionNo'],
    ['characterVersionNo 문자열', { characterId: CHARACTER_ID, characterVersionNo: '1' }, 'characterVersionNo'],
    ['personaId가 UUID 아님', { characterId: CHARACTER_ID, characterVersionNo: 1, personaId: 'x' }, 'personaId'],
    ['modelProfileId가 빈 문자열', { characterId: CHARACTER_ID, characterVersionNo: 1, modelProfileId: '' }, 'modelProfileId'],
    ['modelProfileId 형식 위반', { characterId: CHARACTER_ID, characterVersionNo: 1, modelProfileId: 'Not Valid!' }, 'modelProfileId'],
    ['greetingIndex 음수', { characterId: CHARACTER_ID, characterVersionNo: 1, greetingIndex: -1 }, 'greetingIndex'],
    ['greetingIndex 소수', { characterId: CHARACTER_ID, characterVersionNo: 1, greetingIndex: 0.5 }, 'greetingIndex'],
    ['greetingIndex 문자열', { characterId: CHARACTER_ID, characterVersionNo: 1, greetingIndex: '0' }, 'greetingIndex'],
    ['greetingIndex 최대 초과', { characterId: CHARACTER_ID, characterVersionNo: 1, greetingIndex: CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT + 1 }, 'greetingIndex'],
  ])('%s는 거부하고 이슈 경로가 %j다', (_label, body, path) => {
    const result = CreateSessionRequestSchema.safeParse(body);

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toContain(path);
  });

  it('greetingIndex는 0부터 대체 인사 최대 개수(20)까지 허용한다', () => {
    expect(CHARACTER_ALTERNATE_GREETINGS_MAX_COUNT).toBe(20);
    for (const greetingIndex of [0, 1, 20]) {
      expect(CreateSessionRequestSchema.safeParse({ characterId: CHARACTER_ID, characterVersionNo: 1, greetingIndex }).success).toBe(true);
    }
  });

  it('오류 메시지는 한국어다', () => {
    const version = CreateSessionRequestSchema.safeParse({ characterId: CHARACTER_ID });
    expect(version.error?.issues).toMatchObject([{ path: ['characterVersionNo'], message: '캐릭터 버전 번호가 필요합니다.' }]);

    const greeting = CreateSessionRequestSchema.safeParse({ characterId: CHARACTER_ID, characterVersionNo: 1, greetingIndex: 21 });
    expect(greeting.error?.issues).toMatchObject([{ path: ['greetingIndex'], message: '첫 인사 번호가 올바르지 않습니다.' }]);
  });

  it.each(['rerankMode', 'ownerId', 'title', 'activeLeafId'])('알 수 없는 키 %s는 거부한다 (path 빈 문자열)', (key) => {
    const result = CreateSessionRequestSchema.safeParse({ characterId: CHARACTER_ID, characterVersionNo: 1, [key]: 'x' });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ code: 'unrecognized_keys', path: [] }]);
  });

  it('객체가 아니면 거부한다', () => {
    for (const value of [null, [], 'x', 1]) {
      expect(CreateSessionRequestSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe('UpdateSessionRequestSchema', () => {
  it('title만 주면 trim된 값으로 통과한다', () => {
    expect(UpdateSessionRequestSchema.parse({ title: '  새 제목  ' })).toEqual({ title: '새 제목' });
  });

  it('modelProfileId만 주면 통과한다', () => {
    expect(UpdateSessionRequestSchema.parse({ modelProfileId: 'qwen3-8b' })).toEqual({ modelProfileId: 'qwen3-8b' });
  });

  it('title과 modelProfileId를 함께 줄 수 있다', () => {
    expect(UpdateSessionRequestSchema.parse({ title: 't', modelProfileId: 'qwen3-8b' })).toEqual({ title: 't', modelProfileId: 'qwen3-8b' });
  });

  it('빈 문자열 title(기본 제목으로 되돌리기)은 변경 항목으로 인정한다', () => {
    expect(UpdateSessionRequestSchema.parse({ title: '' })).toEqual({ title: '' });
    expect(UpdateSessionRequestSchema.parse({ title: '   ' })).toEqual({ title: '' });
  });

  it('빈 객체는 "변경할 항목이 없습니다."로 거부한다 (path 빈 문자열)', () => {
    const result = UpdateSessionRequestSchema.safeParse({});

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ path: [], message: '변경할 항목이 없습니다.' }]);
  });

  it('title: undefined만 있는 객체도 "변경할 항목이 없습니다."다', () => {
    const result = UpdateSessionRequestSchema.safeParse({ title: undefined });

    expect(result.error?.issues).toMatchObject([{ message: '변경할 항목이 없습니다.' }]);
  });

  it.each(['personaId', 'rerankMode', 'characterId', 'greetingIndex', 'lastActiveAt'])('알 수 없는 키 %s는 거부한다', (key) => {
    const result = UpdateSessionRequestSchema.safeParse({ title: 't', [key]: 'x' });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ code: 'unrecognized_keys', path: [] }]);
  });

  it('제목 규칙(81자, NUL, 서로게이트)을 그대로 적용한다 (path title)', () => {
    for (const title of ['가'.repeat(81), 'a\u0000b', '\ud800']) {
      const result = UpdateSessionRequestSchema.safeParse({ title });
      expect(result.success, JSON.stringify(title)).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(['title']);
    }
  });

  it('modelProfileId 형식이 잘못되면 거부한다 (path modelProfileId)', () => {
    const result = UpdateSessionRequestSchema.safeParse({ modelProfileId: '' });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['modelProfileId']);
  });
});

// Fastify 쿼리 파서가 만드는 것과 같은 프로토타입 없는 객체
function nullPrototypeQuery(entries: Readonly<Record<string, string>>): Record<string, string> {
  const query: Record<string, string> = {};
  Object.setPrototypeOf(query, null);
  for (const [key, value] of Object.entries(entries)) {
    query[key] = value;
  }
  return query;
}

describe('SessionListQuerySchema (limit 파싱)', () => {
  it('빈 쿼리는 limit 기본값 200이다', () => {
    expect(SessionListQuerySchema.parse({})).toEqual({ limit: 200 });
  });

  it.each([
    ['1', 1],
    ['20', 20],
    ['200', 200],
    ['0200', 200],
    ['0001', 1],
  ])('limit=%s는 숫자 %d로 통과한다', (raw, expected) => {
    expect(SessionListQuerySchema.parse({ limit: raw }).limit).toBe(expected);
  });

  it.each([
    ['0', '범위 아래'],
    ['201', '범위 위'],
    ['9999', '4자리 범위 위'],
    ['10000', '5자리'],
    ['abc', '문자'],
    ['1e1', '지수 표기'],
    [' 5', '앞 공백'],
    ['5 ', '뒤 공백'],
    ['-1', '음수'],
    ['+5', '부호'],
    ['1.5', '소수'],
    ['', '빈 문자열'],
    ['0x10', '16진수'],
    ['５', '전각 숫자'],
    ['٥', '아라비아 숫자'],
  ])('limit=%j(%s)는 "limit은 1~200 사이의 정수여야 합니다."로 거부한다', (raw) => {
    const result = SessionListQuerySchema.safeParse({ limit: raw });

    expect(result.success).toBe(false);
    expect(result.error?.issues).toMatchObject([{ path: ['limit'], message: 'limit은 1~200 사이의 정수여야 합니다.' }]);
  });

  it('반복 키로 생긴 배열(?limit=1&limit=2)은 거부한다', () => {
    const result = SessionListQuerySchema.safeParse({ limit: ['1', '2'] });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['limit']);
  });

  it('숫자 타입 limit은 거부한다 (쿼리 값은 문자열만)', () => {
    expect(SessionListQuerySchema.safeParse({ limit: 5 }).success).toBe(false);
  });

  it('characterId는 UUID여야 하고 통과하면 그대로 돌려준다', () => {
    expect(SessionListQuerySchema.parse({ characterId: CHARACTER_ID, limit: '20' })).toEqual({ characterId: CHARACTER_ID, limit: 20 });

    const bad = SessionListQuerySchema.safeParse({ characterId: 'x' });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.path).toEqual(['characterId']);
  });

  it('알 수 없는 쿼리 키(before, offset, cursor)는 거부한다', () => {
    for (const key of ['before', 'offset', 'cursor', 'Limit']) {
      const result = SessionListQuerySchema.safeParse({ [key]: '1' });
      expect(result.success, key).toBe(false);
      expect(result.error?.issues).toMatchObject([{ code: 'unrecognized_keys', path: [] }]);
    }
  });

  it('프로토타입이 없는 객체(Fastify 쿼리 파서 결과)도 파싱한다', () => {
    const query = nullPrototypeQuery({ limit: '5' });

    expect(Object.getPrototypeOf(query)).toBeNull();
    expect(SessionListQuerySchema.parse(query)).toEqual({ limit: 5 });
    expect(SessionListQuerySchema.parse(nullPrototypeQuery({}))).toEqual({ limit: 200 });
  });

  it('프로토타입이 없는 객체의 알 수 없는 키도 거부한다', () => {
    const query = nullPrototypeQuery({ before: 'x' });

    expect(SessionListQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe('SessionMessagesQuerySchema (AC18)', () => {
  it('빈 쿼리는 기본 limit 50이고 before는 없다', () => {
    expect(SessionMessagesQuerySchema.parse({})).toEqual({ limit: 50 });
  });

  it('limit은 1~200의 숫자 문자열만 받는다', () => {
    expect(SessionMessagesQuerySchema.parse({ limit: '1' })).toEqual({ limit: 1 });
    expect(SessionMessagesQuerySchema.parse({ limit: '50' })).toEqual({ limit: 50 });
    expect(SessionMessagesQuerySchema.parse({ limit: '200' })).toEqual({ limit: 200 });
    for (const limit of ['0', '201', '-1', '1e1', ' 5', '5 ', '1.5', '0x10', '', 'abc', '00001', '99999']) {
      expect(SessionMessagesQuerySchema.safeParse({ limit }).success, JSON.stringify(limit)).toBe(false);
    }
  });

  it('반복 키로 생긴 배열이나 숫자 타입 limit은 거부한다', () => {
    expect(SessionMessagesQuerySchema.safeParse({ limit: ['1', '2'] }).success).toBe(false);
    expect(SessionMessagesQuerySchema.safeParse({ limit: 5 }).success).toBe(false);
  });

  it('before는 UUID 문자열만 받는다', () => {
    const before = uuidv7();
    expect(SessionMessagesQuerySchema.parse({ before })).toEqual({ before, limit: 50 });
    expect(SessionMessagesQuerySchema.parse({ before, limit: '10' })).toEqual({ before, limit: 10 });
    for (const bad of ['x', '2026-01-01', '', '123']) {
      expect(SessionMessagesQuerySchema.safeParse({ before: bad }).success, bad).toBe(false);
    }
    expect(SessionMessagesQuerySchema.safeParse({ before: [before, before] }).success).toBe(false);
  });

  it('알 수 없는 키는 거부한다 (after 등)', () => {
    expect(SessionMessagesQuerySchema.safeParse({ after: uuidv7() }).success).toBe(false);
    expect(SessionMessagesQuerySchema.safeParse({ limit: '5', cursor: 'x' }).success).toBe(false);
  });

  it('프로토타입이 없는 객체(Fastify 쿼리 파서 결과)도 파싱한다', () => {
    expect(SessionMessagesQuerySchema.parse(nullPrototypeQuery({}))).toEqual({ limit: 50 });
    expect(SessionMessagesQuerySchema.parse(nullPrototypeQuery({ limit: '3' }))).toEqual({ limit: 3 });
    expect(SessionMessagesQuerySchema.safeParse(nullPrototypeQuery({ after: 'x' })).success).toBe(false);
  });
});

describe('응답 스키마', () => {
  const now = '2026-01-02T03:04:05.678Z';
  const base = {
    id: uuidv4(),
    title: '',
    character: { id: CHARACTER_ID, name: '예시 캐릭터' },
    characterVersion: { id: uuidv4(), versionNo: 1, lang: 'ko' },
    persona: null,
    modelProfileId: 'qwen3-8b',
    lastActiveAt: now,
    createdAt: now,
  };

  it('SessionSchema는 greetingIndex를 포함하고 persona는 null 또는 참조다', () => {
    expect(SessionSchema.safeParse({ ...base, greetingIndex: 0 }).success).toBe(true);
    expect(SessionSchema.safeParse({ ...base, greetingIndex: 2, persona: { id: PERSONA_ID, name: '예시 페르소나' } }).success).toBe(true);
    expect(SessionSchema.safeParse({ ...base }).success).toBe(false);
    expect(SessionSchema.safeParse({ ...base, greetingIndex: -1 }).success).toBe(false);
  });

  it('SessionSchema는 오프셋 있는 ISO 시각만 허용한다', () => {
    expect(SessionSchema.safeParse({ ...base, greetingIndex: 0, createdAt: '2026-01-02' }).success).toBe(false);
    expect(SessionSchema.safeParse({ ...base, greetingIndex: 0, createdAt: '2026-01-02T03:04:05+09:00' }).success).toBe(true);
  });

  it('SessionSummarySchema는 lastMessagePreview가 문자열 또는 null이다', () => {
    expect(SessionSummarySchema.safeParse({ ...base, lastMessagePreview: null }).success).toBe(true);
    expect(SessionSummarySchema.safeParse({ ...base, lastMessagePreview: '미리보기' }).success).toBe(true);
    expect(SessionSummarySchema.safeParse({ ...base }).success).toBe(false);
  });

  it('SessionSchema는 알 수 없는 characterVersion.lang을 거부한다', () => {
    expect(SessionSchema.safeParse({ ...base, greetingIndex: 0, characterVersion: { id: uuidv4(), versionNo: 1, lang: 'xx' } }).success).toBe(false);
    expect(SessionSchema.safeParse({ ...base, greetingIndex: 0, characterVersion: { id: uuidv4(), versionNo: 0, lang: 'ko' } }).success).toBe(false);
  });

  it('SessionListResponseSchema는 items 배열이다', () => {
    expect(SessionListResponseSchema.safeParse({ items: [] }).success).toBe(true);
    expect(SessionListResponseSchema.safeParse({ items: [{ ...base, lastMessagePreview: null }] }).success).toBe(true);
    expect(SessionListResponseSchema.safeParse({}).success).toBe(false);
  });

  it('SessionMessageListResponseSchema는 메시지 필드를 검증한다', () => {
    const message = {
      id: uuidv7(),
      parentId: null,
      role: 'assistant',
      content: '{{char}} 안녕',
      status: 'complete',
      modelProfileId: null,
      finishReason: null,
      errorCode: null,
      createdAt: now,
      editedAt: null,
    };
    expect(SessionMessageListResponseSchema.safeParse({ items: [message], nextBefore: null }).success).toBe(true);
    expect(SessionMessageListResponseSchema.safeParse({ items: [{ ...message, role: 'bot' }], nextBefore: null }).success).toBe(false);
    expect(SessionMessageListResponseSchema.safeParse({ items: [{ ...message, status: 'done' }], nextBefore: null }).success).toBe(false);
    expect(SessionMessageListResponseSchema.safeParse({ items: [{ ...message, parentId: 'x' }], nextBefore: null }).success).toBe(false);
    expect(SessionMessageListResponseSchema.safeParse({ items: [{ ...message, editedAt: now }], nextBefore: null }).success).toBe(true);
  });

  it('SessionMessage는 finishReason/errorCode를 검증한다 (CR-2: 누락은 거부, null은 허용)', () => {
    const message = {
      id: uuidv7(),
      parentId: null,
      role: 'assistant',
      content: '응답',
      status: 'complete',
      modelProfileId: 'qwen3-8b',
      finishReason: null,
      errorCode: null,
      createdAt: now,
      editedAt: null,
    };
    const parsed = SessionMessageListResponseSchema.parse({ items: [message], nextBefore: null });
    expect(parsed.items[0]).toMatchObject({ finishReason: null, errorCode: null });
    expect(parsed.nextBefore).toBeNull();

    const full = (extra: Record<string, unknown>): boolean =>
      SessionMessageListResponseSchema.safeParse({ items: [{ ...message, ...extra }], nextBefore: null }).success;
    expect(full({ finishReason: 'stop', errorCode: null })).toBe(true);
    expect(full({ finishReason: 'length', errorCode: null })).toBe(true);
    expect(full({ status: 'failed', errorCode: 'timeout' })).toBe(true);
    expect(full({ finishReason: 'cancelled' })).toBe(false);
    expect(full({ errorCode: 'unknown' })).toBe(false);
  });

  it('CR-2: finishReason/errorCode/nextBefore가 누락된 응답은 null로 채우지 않고 거부한다', () => {
    const complete = {
      id: uuidv7(),
      parentId: null,
      role: 'assistant',
      content: '응답',
      status: 'complete',
      modelProfileId: 'qwen3-8b',
      finishReason: null,
      errorCode: null,
      createdAt: now,
      editedAt: null,
    };
    expect(SessionMessageListResponseSchema.safeParse({ items: [complete], nextBefore: null }).success).toBe(true);

    const without = (key: string): Record<string, unknown> => Object.fromEntries(Object.entries(complete).filter(([name]) => name !== key));
    const withoutFinishReason = without('finishReason');
    const withoutErrorCode = without('errorCode');
    expect(SessionMessageSchema.safeParse(withoutFinishReason).success).toBe(false);
    expect(SessionMessageSchema.safeParse(withoutErrorCode).success).toBe(false);
    expect(SessionMessageListResponseSchema.safeParse({ items: [withoutFinishReason], nextBefore: null }).success).toBe(false);
    expect(SessionMessageListResponseSchema.safeParse({ items: [withoutErrorCode], nextBefore: null }).success).toBe(false);
    // nextBefore 누락
    expect(SessionMessageListResponseSchema.safeParse({ items: [complete] }).success).toBe(false);
    expect(SessionMessageListResponseSchema.safeParse({ items: [] }).success).toBe(false);
    // undefined도 누락과 같다
    expect(SessionMessageSchema.safeParse({ ...complete, finishReason: undefined }).success).toBe(false);
  });

  it('nextBefore는 메시지 ID 또는 null이다', () => {
    expect(SessionMessageListResponseSchema.safeParse({ items: [], nextBefore: uuidv7() }).success).toBe(true);
    expect(SessionMessageListResponseSchema.safeParse({ items: [], nextBefore: 'x' }).success).toBe(false);
  });
});
