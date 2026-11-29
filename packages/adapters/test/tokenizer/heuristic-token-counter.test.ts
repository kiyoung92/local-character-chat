import { describe, expect, it } from 'vitest';

import { countHeuristicTokens, HEURISTIC_TOKENIZER_ID, heuristicTokenCounter } from '../../src/index.js';

// 휴리스틱 추정 (T3, T9): ASCII 코드 포인트 0.25토큰, 그 밖은 1토큰, 올림

describe('countHeuristicTokens', () => {
  it.each([
    ['', 0],
    ['a', 1],
    ['abcd', 1],
    ['abcde', 2],
    ['a'.repeat(400), 100],
    ['a'.repeat(401), 101],
    ['가', 1],
    ['가나다', 3],
    ['가나다라마바', 6],
    ['日本語', 3],
    // 4 ASCII = 1, 한글 2 = 2 -> 합 3
    ['abcd가나', 3],
    // 1/4 단위 합이 올림된다: 'a' + 한글 1 = 0.25 + 1 = 1.25 -> 2
    ['a가', 2],
    // 이모지는 코드 포인트 1개 = 1토큰 (UTF-16 길이 2가 아니다)
    ['😀', 1],
    ['😀😀😀', 3],
    ['\n', 1],
    ['   ', 1],
  ])('%j -> %i토큰', (text, expected) => {
    expect(countHeuristicTokens(text)).toBe(expected);
  });

  it('정수 연산이라 큰 입력에서도 오차가 없다', () => {
    expect(countHeuristicTokens('a'.repeat(4_000_000))).toBe(1_000_000);
    expect(countHeuristicTokens('가'.repeat(1_000_000))).toBe(1_000_000);
  });

  it('결정적이다', () => {
    expect(countHeuristicTokens('Hello 안녕 😀')).toBe(countHeuristicTokens('Hello 안녕 😀'));
  });

  it('짝 없는 서로게이트도 던지지 않는다', () => {
    expect(() => countHeuristicTokens('a\ud800b')).not.toThrow();
  });
});

describe('heuristicTokenCounter', () => {
  it('modelId는 heuristic이고 count는 countHeuristicTokens와 같다', () => {
    expect(HEURISTIC_TOKENIZER_ID).toBe('heuristic');
    expect(heuristicTokenCounter.modelId).toBe('heuristic');
    expect(heuristicTokenCounter.count('abcd가')).toBe(countHeuristicTokens('abcd가'));
  });
});
