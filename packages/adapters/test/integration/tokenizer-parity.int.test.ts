import { existsSync } from 'node:fs';
import path from 'node:path';

import type { TokenCounter } from '@lcc/core';
import { beforeAll, describe, expect, it } from 'vitest';

import { loadHfTokenCounter, TOKENIZER_MANIFEST, tokenizerDirectory } from '../../src/index.js';
import { WORKSPACE_ROOT } from '../support.js';

// 실제 Qwen/Qwen3-8B 토크나이저 패리티 (T2, T10).
// - `make tokenizers`로 받은 .cache 파일이 없으면 건너뛴다 (make test는 네트워크/캐시 없이도 통과해야 한다, T8).
// - 기대값은 Python `tokenizers` 0.23.3(Rust 구현)으로 같은 tokenizer.json에서 독립 계산한 값이다:
//   Tokenizer.from_file(path).encode(text, add_special_tokens=False).ids 의 길이.
//   (`uv run --no-project --with tokenizers python -I`로 일회성 계산. 테스트 실행 중에는 Python이나 네트워크를 쓰지 않는다.)

const ENTRY = TOKENIZER_MANIFEST.find((entry) => entry.repo === 'Qwen/Qwen3-8B');
if (ENTRY === undefined) {
  throw new Error('Qwen/Qwen3-8B is missing from the tokenizer manifest');
}
const DIR = tokenizerDirectory(path.join(WORKSPACE_ROOT, '.cache', 'tokenizers'), ENTRY);
const CACHE_PRESENT = ENTRY.files.every((file) => existsSync(path.join(DIR, file.name)));

const WORST_CASE_LATENCY_LIMIT_MS = 5_000;

const GOLDEN: readonly (readonly [string, string, number])[] = [
  ['empty', '', 0],
  ['english_short', 'Hello, world!', 4],
  ['korean_sentence', '안녕하세요, 만나서 반갑습니다.', 10],
  ['dialog_macros', '{{user}}: 안녕\n{{char}}: 반가워요', 15],
  ['japanese', 'こんにちは世界', 2],
  ['emoji', 'emoji 😀🎉 test', 4],
  ['whitespace_only', '   \n\n  ', 2],
  ['combining', 'é café', 2],
  ['special_like', '<|im_start|>user\nhi<|im_end|>', 5],
  ['mixed_multiline', '이름: 예시\n성격: calm and kind\n시나리오: 도서관에서 만난다.\n\n  들여쓰기 유지', 32],
  ['korean_long', '가나다라마바사 '.repeat(2000), 14_001],
  ['english_long', 'The quick brown fox jumps over the lazy dog. '.repeat(500), 5_001],
  ['digits_punct', '1234567890 !@#$%^&*()_+ [] {} <> ?', 23],
];

describe.skipIf(!CACHE_PRESENT)('Qwen/Qwen3-8B 토크나이저 패리티 (캐시가 있을 때만 실행)', () => {
  let counter: TokenCounter;
  let loadMs = 0;

  beforeAll(async () => {
    const started = performance.now();
    const result = await loadHfTokenCounter(DIR, ENTRY);
    if (!result.ok) {
      throw new Error(`${result.error.kind}: ${result.error.message}`);
    }
    counter = result.value;
    loadMs = performance.now() - started;
  });

  it('매니페스트의 해시와 일치하는 실제 파일을 로딩한다 (부팅 시간 기록)', () => {
    expect(counter.modelId).toBe('Qwen/Qwen3-8B');
    // 기록용 출력: 부팅 시 로딩 시간
    console.info(`[tokenizer-parity] Qwen3-8B load: ${loadMs.toFixed(0)} ms`);
    expect(loadMs).toBeLessThan(WORST_CASE_LATENCY_LIMIT_MS);
  });

  it.each(GOLDEN)('Python tokenizers 기준 토큰 수와 일치한다: %s', (_name, text, expected) => {
    expect(counter.count(text)).toBe(expected);
  });

  it('특수 토큰 문자열(<|im_start|> 등)이 있어도 던지지 않고 결정적이다', () => {
    expect(counter.count('<|im_start|><|im_end|><|endoftext|>')).toBe(counter.count('<|im_start|><|im_end|><|endoftext|>'));
  });

  it('최악 크기 정의(5개 필드 모두 한도, 약 35만 자)의 카운트 지연이 5초 미만이다 (T10)', () => {
    const sentence = '이름은 예시이며 calm and kind 한 성격이다. {{user}}: 안녕 {{char}}: 반가워요\n';
    const field = (length: number): string => sentence.repeat(Math.ceil(length / sentence.length)).slice(0, length);
    // 블록 ①에 들어가는 필드만: systemPrompt 10k, description 20k, personality 10k, scenario 10k, exampleDialogs 30 x 10k
    const text = [field(10_000), field(20_000), field(10_000), field(10_000), ...Array.from({ length: 30 }, () => field(10_000))].join('\n\n');
    expect(text.length).toBeGreaterThan(340_000);

    const started = performance.now();
    const tokens = counter.count(text);
    const elapsedMs = performance.now() - started;

    console.info(`[tokenizer-parity] worst-case count: ${String(text.length)} chars -> ${String(tokens)} tokens in ${elapsedMs.toFixed(0)} ms`);
    expect(tokens).toBeGreaterThan(100_000);
    expect(elapsedMs).toBeLessThan(WORST_CASE_LATENCY_LIMIT_MS);
  });
});
