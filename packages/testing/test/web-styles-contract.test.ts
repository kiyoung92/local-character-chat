import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// 참고: 웹 vitest 프로젝트에서는 `styles.css?raw`가 빈 문자열로 치환된다 (vitest가 CSS 요청을 비운다).
// 또한 웹 테스트는 node:* 를 import할 수 없으므로 Node 쪽(@lcc/testing)에서 파일을 직접 읽는다.

const STYLES_PATH = path.resolve(import.meta.dirname, '..', '..', '..', 'apps', 'web', 'src', 'styles.css');
const stylesCss = readFileSync(STYLES_PATH, 'utf8');

// styles.css 계약 (AC1.5): Tailwind 진입, .dark 기반 다크 변형, --color-* 네임스페이스에 hex 직접 대입 금지
// (색 값은 :root/.dark의 토큰에만 두고 @theme inline이 var()로 연결한다)

// 주석을 지워 주석 속 예시 문구가 검사에 영향을 주지 않게 한다
function stripComments(css: string): string {
  return css.replaceAll(/\/\*[\s\S]*?\*\//g, '');
}

// `--color-*` 속성에 hex 색 리터럴(#rgb, #rgba, #rrggbb, #rrggbbaa)을 대입한 선언들
function hexColorAssignments(css: string): string[] {
  const declarations = stripComments(css).match(/--color-[\w-]+\s*:[^;{}]*;?/g) ?? [];
  return declarations.filter((declaration) => /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z])/.test(declaration));
}

describe('styles.css 계약', () => {
  it('파일을 실제로 읽었다 (빈 문자열로 공허하게 통과하지 않는다)', () => {
    expect(stylesCss.length).toBeGreaterThan(500);
  });

  it("`@import 'tailwindcss';`로 Tailwind를 불러온다", () => {
    expect(stripComments(stylesCss)).toMatch(/^@import 'tailwindcss';$/m);
  });

  it('다크 변형은 정확히 `@custom-variant dark (&:where(.dark, .dark *));` 로 선언한다', () => {
    const lines = stripComments(stylesCss)
      .split('\n')
      .map((line) => line.trim());
    expect(lines).toContain('@custom-variant dark (&:where(.dark, .dark *));');
    expect(lines.filter((line) => line.startsWith('@custom-variant dark'))).toHaveLength(1);
  });

  it('--color-* 커스텀 속성에 hex 색 리터럴을 직접 대입하지 않는다', () => {
    expect(hexColorAssignments(stylesCss)).toEqual([]);
  });

  it('토큰은 :root와 .dark 블록에 정의된다 (hex는 --color-* 밖에서만 쓰인다)', () => {
    const css = stripComments(stylesCss);
    expect(css).toMatch(/:root\s*\{/);
    expect(css).toMatch(/\.dark\s*\{/);
    expect(css).toMatch(/--background:\s*#[0-9a-fA-F]{3,8}\s*;/);
  });

  it('@theme inline이 토큰을 var()로 연결한다', () => {
    expect(stripComments(stylesCss)).toMatch(/@theme inline\s*\{[\s\S]*--color-background:\s*var\(--background\)/);
  });
});

// 블록 선택자(`:root`, `.dark`)의 본문 (중첩 블록이 없는 토큰 블록만 대상이다)
function blockBody(css: string, selector: string): string {
  const escaped = selector.replaceAll('.', '\\.');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^{}]*)\\}`).exec(stripComments(css));
  if (match?.[1] === undefined) {
    throw new Error(`${selector} block not found`);
  }
  return match[1];
}

function tokenHex(body: string, token: string): string {
  const match = new RegExp(`${token}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(body);
  if (match?.[1] === undefined) {
    throw new Error(`${token} 6-digit hex not found`);
  }
  return match[1];
}

// WCAG 2.x 상대 휘도와 대비
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels.map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(full);
    }
    return /\.(?:tsx?|css)$/.test(entry.name) ? [full] : [];
  });
}

describe('오류 글자색 토큰 --destructive-text', () => {
  const WCAG_AA_TEXT = 4.5;

  it(':root와 .dark에 모두 정의되고 서로 다른 값이다 (다크에서 밝은 색)', () => {
    const light = tokenHex(blockBody(stylesCss, ':root'), '--destructive-text');
    const dark = tokenHex(blockBody(stylesCss, '.dark'), '--destructive-text');
    expect(light.toLowerCase()).not.toBe(dark.toLowerCase());
    expect(luminance(dark)).toBeGreaterThan(luminance(light));
  });

  it('@theme inline에서 --color-destructive-text: var(--destructive-text)로 연결된다 (text-destructive-text 유틸리티)', () => {
    const theme = /@theme inline\s*\{([^{}]*)\}/.exec(stripComments(stylesCss))?.[1] ?? '';
    expect(theme).toMatch(/--color-destructive-text:\s*var\(--destructive-text\)\s*;/);
  });

  it.each([
    [':root', '--card'],
    [':root', '--background'],
    ['.dark', '--card'],
    ['.dark', '--background'],
  ])('%s의 --destructive-text는 같은 테마의 %s 위에서 WCAG AA 일반 글자 대비(4.5:1) 이상이다', (selector, surface) => {
    const body = blockBody(stylesCss, selector);
    expect(contrast(tokenHex(body, '--destructive-text'), tokenHex(body, surface))).toBeGreaterThanOrEqual(WCAG_AA_TEXT);
  });

  it('버튼 배경용 --destructive를 글자색으로 쓰는 `text-destructive` 유틸리티가 소스에 남아 있지 않다', () => {
    const webSrc = path.resolve(import.meta.dirname, '..', '..', '..', 'apps', 'web', 'src');
    const offenders = sourceFiles(webSrc).filter((file) => /(?<![\w-])(?:[\w-]+:)*text-destructive(?![\w-])/.test(readFileSync(file, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('대비 계산기 자체 검증: 흑백 21:1, 동일 색 1:1', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#777777')).toBeCloseTo(1, 5);
  });

  it('대비 검사는 부족한 색을 실제로 잡는다 (다크 카드 위의 버튼 배경색 #c53030은 4.5:1 미만)', () => {
    expect(contrast('#c53030', tokenHex(blockBody(stylesCss, '.dark'), '--card'))).toBeLessThan(WCAG_AA_TEXT);
  });
});

describe('hex 대입 검출기 자체 검증 (인라인 예제)', () => {
  it('--color-* 에 대한 hex 대입을 잡는다 (3/4/6/8자리, 대소문자, 공백 변형)', () => {
    for (const value of ['#fff', '#FFFF', '#1d4ed8', '#1D4ED8', '#1d4ed8cc']) {
      expect(hexColorAssignments(`@theme { --color-brand: ${value}; }`), value).toHaveLength(1);
      expect(hexColorAssignments(`:root{--color-brand:${value}}`), value).toHaveLength(1);
    }
  });

  it('여러 줄 선언과 .dark 블록 안의 대입도 잡는다', () => {
    expect(hexColorAssignments('.dark {\n  --color-surface:\n    #121317;\n}')).toHaveLength(1);
  });

  it('var() 참조, 비 --color-* 속성의 hex, 주석 속 hex는 위반이 아니다', () => {
    expect(hexColorAssignments('@theme inline { --color-background: var(--background); }')).toEqual([]);
    expect(hexColorAssignments(':root { --background: #f6f7f9; --status-ok-fg: #0d5527; }')).toEqual([]);
    expect(hexColorAssignments('/* --color-brand: #fff; */\n:root { --background: #fff; }')).toEqual([]);
  });
});
