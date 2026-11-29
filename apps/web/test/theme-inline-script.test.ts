import { beforeEach, describe, expect, it } from 'vitest';

import indexHtml from '../index.html?raw';
import { applyResolvedTheme, readStoredThemePreference, resolveTheme } from '../src/theme/theme';
import { installMatchMedia, resetThemeEnvironment } from './theme-support';

// index.html의 인라인 스크립트(첫 페인트 전 테마 적용)는 src/theme/theme.ts와 같은 규칙을 따라야 한다

function inlineThemeScript(): string {
  const match = /<script>([\s\S]*?)<\/script>/.exec(indexHtml);
  const code = match?.[1];
  if (code === undefined) {
    throw new Error('inline theme script not found in index.html');
  }
  return code;
}

interface ScriptEnvironment {
  readonly prefersDark: boolean;
  // 저장된 테마 값 (null이면 저장값 없음)
  readonly stored: string | null;
  // true이면 localStorage 접근이 예외를 던진다
  readonly storageThrows?: boolean;
}

// 인라인 스크립트는 jsdom 문서의 실제 창(vm 컨텍스트)에서 실행되며 테스트 코드의 전역 대역을 보지 못한다.
// 그래서 같은 스크립트 요소 안에서 matchMedia와 저장소를 먼저 준비한 뒤 인라인 스크립트를 이어서 실행한다.
function runInlineScript(environment: ScriptEnvironment): void {
  const throwsStorage = environment.storageThrows === true;
  const preamble = [
    `window.matchMedia = function (query) { return { matches: ${String(environment.prefersDark)}, media: query }; };`,
    throwsStorage
      ? "var originalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage'); Object.defineProperty(window, 'localStorage', { configurable: true, get: function () { throw new Error('denied'); } });"
      : environment.stored === null
        ? "window.localStorage.removeItem('lcc.theme');"
        : `window.localStorage.setItem('lcc.theme', ${JSON.stringify(environment.stored)});`,
  ].join('\n');
  const script = document.createElement('script');
  // 저장소 접근을 막은 경우에도 다른 테스트에 영향이 없도록 finally에서 원래 속성으로 되돌린다
  const restore = throwsStorage ? "Object.defineProperty(window, 'localStorage', originalStorage);" : '';
  script.textContent = `${preamble}\ntry {\n${inlineThemeScript()}\n} finally { ${restore} }`;
  document.head.append(script);
  script.remove();
}

beforeEach(() => {
  resetThemeEnvironment();
});

describe('index.html 인라인 테마 스크립트', () => {
  const STORED_VALUES: readonly (string | null)[] = [null, 'system', 'light', 'dark', 'purple', '', 'DARK', ' dark'];

  for (const stored of STORED_VALUES) {
    for (const prefersDark of [true, false]) {
      it(`저장값 ${JSON.stringify(stored)} + OS ${prefersDark ? '다크' : '라이트'}: 앱 로직(theme.ts)과 같은 결과를 낸다`, () => {
        installMatchMedia(prefersDark);
        if (stored !== null) {
          window.localStorage.setItem('lcc.theme', stored);
        }
        // 앱 로직(theme.ts)이 같은 입력에서 내리는 결론
        const expected = resolveTheme(readStoredThemePreference(), prefersDark);

        runInlineScript({ prefersDark, stored });

        expect(document.documentElement.classList.contains('dark')).toBe(expected === 'dark');
        expect(document.documentElement.style.colorScheme).toBe(expected);

        // 앱 로직으로 적용한 결과와도 같다
        const reference = document.createElement('div');
        applyResolvedTheme(expected, reference);
        expect(reference.classList.contains('dark')).toBe(document.documentElement.classList.contains('dark'));
      });
    }
  }

  it('저장소 접근이 예외를 던져도 OS 설정을 따른다 (예외가 새지 않는다)', () => {
    expect(() => {
      runInlineScript({ prefersDark: true, stored: null, storageThrows: true });
    }).not.toThrow();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe('dark');
  });

  it('저장소 접근이 예외를 던지고 OS가 라이트면 라이트다', () => {
    runInlineScript({ prefersDark: false, stored: null, storageThrows: true });
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('이미 .dark가 있어도 라이트 저장값이면 제거한다', () => {
    document.documentElement.classList.add('dark');

    runInlineScript({ prefersDark: true, stored: 'light' });

    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('인라인 스크립트는 모듈 스크립트보다 먼저 온다 (첫 페인트 전 테마 적용)', () => {
    const inlineIndex = indexHtml.indexOf('<script>');
    const moduleIndex = indexHtml.indexOf('<script type="module"');
    expect(inlineIndex).toBeGreaterThanOrEqual(0);
    expect(moduleIndex).toBeGreaterThanOrEqual(0);
    expect(inlineIndex).toBeLessThan(moduleIndex);
    // 모듈 스크립트 앞에 다른 <script>가 끼어들지 않는다 (인라인 스크립트가 첫 번째 스크립트)
    expect(indexHtml.slice(0, inlineIndex)).not.toContain('<script');
  });

  it('스크립트는 저장소 키로 lcc.theme을 쓰고 color-scheme 메타를 선언한다', () => {
    expect(inlineThemeScript()).toContain("'lcc.theme'");
    expect(indexHtml).toContain('<meta name="color-scheme" content="light dark" />');
  });
});
