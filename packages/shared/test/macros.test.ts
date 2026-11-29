import { describe, expect, it } from 'vitest';

import { DEFAULT_USER_NAME_KO, DEFAULT_USER_NAME_OTHER, macroUserName, substituteMacros } from '../src/index.js';

// {{char}}/{{user}} 매크로 치환 (AC26, AC31): 대소문자 무시, 한 번만 치환, 평문, 페르소나 없을 때 lang별 대체 이름

const VALUES = { char: '예시 캐릭터', user: '예시 사용자' } as const;

describe('substituteMacros', () => {
  it('{{char}}와 {{user}}를 치환한다', () => {
    expect(substituteMacros('{{char}}: 안녕, {{user}}!', VALUES)).toBe('예시 캐릭터: 안녕, 예시 사용자!');
  });

  it('같은 토큰이 여러 번 나와도 모두 치환한다', () => {
    expect(substituteMacros('{{char}}{{char}} {{user}}{{user}}', VALUES)).toBe('예시 캐릭터예시 캐릭터 예시 사용자예시 사용자');
  });

  it.each(['{{CHAR}}', '{{Char}}', '{{cHaR}}'])('토큰 %s는 대소문자와 관계없이 치환한다', (token) => {
    expect(substituteMacros(token, VALUES)).toBe('예시 캐릭터');
  });

  it.each(['{{USER}}', '{{User}}', '{{uSeR}}'])('토큰 %s는 대소문자와 관계없이 치환한다', (token) => {
    expect(substituteMacros(token, VALUES)).toBe('예시 사용자');
  });

  it('중괄호 안에 공백이 있는 {{ char }}, {{char }}, {{ user}}는 그대로 둔다', () => {
    const text = '{{ char }} {{char }} {{ user}} {{ user }}';
    expect(substituteMacros(text, VALUES)).toBe(text);
  });

  it('다른 매크로({{original}}, {{random}})와 알 수 없는 토큰은 그대로 둔다', () => {
    const text = '{{original}} {{random}} {{chars}} {{username}} {char} {{}}';
    expect(substituteMacros(text, VALUES)).toBe(text);
  });

  it('한 번만 치환한다: 치환된 값에 들어 있는 {{user}}를 다시 치환하지 않는다', () => {
    expect(substituteMacros('{{char}}', { char: '{{user}}', user: '예시 사용자' })).toBe('{{user}}');
    expect(substituteMacros('{{user}}', { char: '예시 캐릭터', user: '{{char}}' })).toBe('{{char}}');
  });

  it('이름이 {{char}}인 페르소나({{user}})도 그대로 남는다 (단일 패스)', () => {
    expect(substituteMacros('안녕 {{user}}, 나는 {{char}}', { char: '{{user}}', user: '{{char}}' })).toBe('안녕 {{char}}, 나는 {{user}}');
  });

  it('치환 값의 $ 패턴($&, $1, $$)은 특수 의미 없이 글자 그대로 들어간다', () => {
    expect(substituteMacros('{{char}}|{{user}}', { char: "$&$1$$$'", user: '$`' })).toBe("$&$1$$$'|$`");
  });

  it('값이 빈 문자열이면 토큰을 빈 문자열로 바꾼다', () => {
    expect(substituteMacros('a{{char}}b', { char: '', user: '' })).toBe('ab');
  });

  it('출력은 평문이다: HTML과 마크다운을 이스케이프하거나 해석하지 않는다', () => {
    expect(substituteMacros('{{char}} <b>굵게</b> **강조**', { char: '<img src=x onerror=alert(1)>', user: 'u' })).toBe(
      '<img src=x onerror=alert(1)> <b>굵게</b> **강조**',
    );
  });

  it('줄바꿈과 매크로가 없는 텍스트, 빈 문자열을 그대로 돌려준다', () => {
    expect(substituteMacros('첫 줄\n둘째 줄', VALUES)).toBe('첫 줄\n둘째 줄');
    expect(substituteMacros('', VALUES)).toBe('');
  });

  it('여러 번 호출해도 결과가 같다 (전역 정규식 lastIndex 상태가 남지 않는다)', () => {
    const first = substituteMacros('{{char}}', VALUES);
    const second = substituteMacros('{{char}}', VALUES);
    const third = substituteMacros('{{user}}{{char}}', VALUES);
    expect([first, second, third]).toEqual(['예시 캐릭터', '예시 캐릭터', '예시 사용자예시 캐릭터']);
  });

  it('서로게이트 쌍(이모지)이 들어 있는 텍스트와 값도 깨지지 않는다', () => {
    expect(substituteMacros('😀{{char}}😀', { char: '🙂', user: 'u' })).toBe('😀🙂😀');
  });
});

describe('macroUserName', () => {
  it('페르소나 이름이 있으면 그대로 쓴다 (lang과 무관)', () => {
    expect(macroUserName('예시 페르소나', 'ko')).toBe('예시 페르소나');
    expect(macroUserName('Example Persona', 'en')).toBe('Example Persona');
  });

  it('페르소나가 없으면 ko는 "사용자", 그 외는 "User"다', () => {
    expect(macroUserName(null, 'ko')).toBe('사용자');
    expect(macroUserName(null, 'en')).toBe('User');
    expect(macroUserName(null, 'ja')).toBe('User');
  });

  it('빈 이름("")은 페르소나가 있는 것으로 보고 그대로 돌려준다 (null만 대체한다)', () => {
    expect(macroUserName('', 'ko')).toBe('');
  });

  it('대체 이름 상수가 노출된다', () => {
    expect(DEFAULT_USER_NAME_KO).toBe('사용자');
    expect(DEFAULT_USER_NAME_OTHER).toBe('User');
  });
});
