import type { TokenCounter } from '@lcc/core';

// 토크나이저 파일이 없을 때의 대략적인 토큰 추정.
// ASCII 코드 포인트는 0.25토큰(영문 약 4자 = 1토큰), 그 밖의 코드 포인트(한글, 한자, 이모지 등)는 1토큰으로 보고 올림한다.
// 정수 연산(1/4 단위)으로 계산해 부동소수점 오차가 없다.

export const HEURISTIC_TOKENIZER_ID = 'heuristic';

export function countHeuristicTokens(text: string): number {
  let quarters = 0;
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    quarters += codePoint <= 0x7f ? 1 : 4;
  }
  return Math.ceil(quarters / 4);
}

export const heuristicTokenCounter: TokenCounter = {
  modelId: HEURISTIC_TOKENIZER_ID,
  count: countHeuristicTokens,
};
