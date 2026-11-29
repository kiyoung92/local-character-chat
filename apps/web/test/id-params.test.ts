import { CharacterIdSchema, SessionIdSchema } from '@lcc/shared';
import { describe, expect, it } from 'vitest';

import { idParams } from '../src/routes/id-params';

// 라우트 $id 파라미터 파서: UUID가 아니면 false를 돌려 라우트를 미일치(404)로 만든다 (AC1.4)
// 모든 값은 예제용이다.

const VALID_UUID = '123e4567-e89b-42d3-a456-426614174000';
const OTHER_VALID_UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';

const INVALID_IDS: readonly string[] = [
  '',
  ' ',
  'not-a-uuid',
  '123',
  'new',
  'unknown',
  `${VALID_UUID} `,
  ` ${VALID_UUID}`,
  `${VALID_UUID}0`,
  VALID_UUID.slice(0, -1),
  VALID_UUID.replaceAll('-', ''),
  `{${VALID_UUID}}`,
  '123e4567-e89b-42d3-a456-42661417400g',
  '../123e4567-e89b-42d3-a456-426614174000',
];

describe('idParams(CharacterIdSchema)', () => {
  const params = idParams(CharacterIdSchema);

  it('올바른 UUID는 { id }로 파싱한다', () => {
    expect(params.parse({ id: VALID_UUID })).toEqual({ id: VALID_UUID });
    expect(params.parse({ id: OTHER_VALID_UUID })).toEqual({ id: OTHER_VALID_UUID });
  });

  for (const value of INVALID_IDS) {
    it(`UUID가 아닌 값 ${JSON.stringify(value)}은 false를 돌려준다 (예외를 던지지 않는다)`, () => {
      expect(() => params.parse({ id: value })).not.toThrow();
      expect(params.parse({ id: value })).toBe(false);
    });
  }

  it('스키마의 판단과 항상 일치한다 (대소문자 등 경계값 포함)', () => {
    for (const value of [VALID_UUID.toUpperCase(), '00000000-0000-0000-0000-000000000000', ...INVALID_IDS]) {
      const expected = CharacterIdSchema.safeParse(value);
      const actual = params.parse({ id: value });
      expect(actual === false, JSON.stringify(value)).toBe(!expected.success);
    }
  });

  it('stringify는 { id }를 문자열 파라미터로 되돌린다 (parse와 왕복 가능)', () => {
    const id = CharacterIdSchema.parse(VALID_UUID);
    expect(params.stringify({ id })).toEqual({ id: VALID_UUID });
    expect(params.parse(params.stringify({ id }))).toEqual({ id: VALID_UUID });
  });
});

describe('idParams(SessionIdSchema)', () => {
  const params = idParams(SessionIdSchema);

  it('올바른 UUID는 { id }로 파싱한다', () => {
    expect(params.parse({ id: VALID_UUID })).toEqual({ id: VALID_UUID });
  });

  it('UUID가 아닌 값(숫자 id 포함)은 false를 돌려준다', () => {
    for (const value of ['123', 'abc', '', ' ', `${VALID_UUID}x`]) {
      expect(params.parse({ id: value }), JSON.stringify(value)).toBe(false);
    }
  });

  it('stringify와 parse가 왕복한다', () => {
    const id = SessionIdSchema.parse(OTHER_VALID_UUID);
    expect(params.parse(params.stringify({ id }))).toEqual({ id: OTHER_VALID_UUID });
  });
});
