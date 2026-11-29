import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// apps/web/src 소스 위생 검사 (TypeScript AST 기반, ESLint 규칙과 이중 방어)
// - `as const`를 제외한 타입 단언(AsExpression/TypeAssertion) 금지
// - eslint-disable / @ts-ignore / @ts-expect-error / @ts-nocheck 주석 금지
// 웹 테스트는 node:fs를 쓸 수 없으므로 Node 쪽(@lcc/testing)에서 소스를 읽는다.

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const WEB_SRC = path.join(WORKSPACE_ROOT, 'apps', 'web', 'src');

const FORBIDDEN_COMMENT = /eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck/;

interface Violation {
  readonly line: number;
  readonly kind: 'type-assertion' | 'forbidden-comment';
}

function isConstTypeNode(node: ts.TypeNode): boolean {
  return ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && node.typeName.text === 'const' && node.typeArguments === undefined;
}

function scriptKindOf(fileName: string): ts.ScriptKind {
  return fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

// 소스 하나를 분석해 위반 목록을 돌려준다
function findViolations(fileName: string, text: string): Violation[] {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKindOf(fileName));
  const violations: Violation[] = [];
  const seenComments = new Set<number>();

  const lineOf = (position: number): number => sourceFile.getLineAndCharacterOfPosition(position).line + 1;

  const inspectComments = (ranges: readonly ts.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) {
      if (seenComments.has(range.pos)) {
        continue;
      }
      seenComments.add(range.pos);
      if (FORBIDDEN_COMMENT.test(text.slice(range.pos, range.end))) {
        violations.push({ line: lineOf(range.pos), kind: 'forbidden-comment' });
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isAsExpression(node) && !isConstTypeNode(node.type)) {
      violations.push({ line: lineOf(node.getStart(sourceFile)), kind: 'type-assertion' });
    }
    if (ts.isTypeAssertionExpression(node)) {
      violations.push({ line: lineOf(node.getStart(sourceFile)), kind: 'type-assertion' });
    }
    const children = node.getChildren(sourceFile);
    if (children.length === 0) {
      // 토큰(잎 노드) 앞의 주석과 같은 줄 뒤따르는 주석을 모두 모은다. 문자열/JSX 텍스트 안의 글자는 주석이 아니므로 잡히지 않는다.
      inspectComments(ts.getLeadingCommentRanges(text, node.getFullStart()));
      inspectComments(ts.getTrailingCommentRanges(text, node.getEnd()));
      return;
    }
    for (const child of children) {
      visit(child);
    }
  };

  visit(sourceFile);
  return violations.sort((a, b) => a.line - b.line);
}

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return listSourceFiles(fullPath);
    }
    return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [fullPath] : [];
  });
}

describe('웹 소스 위생 검사기 자체 검증 (인라인 예제)', () => {
  const kinds = (fileName: string, source: string): string[] => findViolations(fileName, source).map(({ kind }) => kind);

  it('`as const`는 허용한다', () => {
    expect(findViolations('a.ts', "export const list = ['a', 'b'] as const;\nexport const obj = { a: 1 } as const;\n")).toEqual([]);
  });

  it('`as string`, `as unknown as Foo` 같은 타입 단언을 잡는다 (중첩은 개수만큼)', () => {
    expect(kinds('a.ts', 'export const a = value as string;\n')).toEqual(['type-assertion']);
    expect(kinds('a.ts', 'export const b = value as unknown as Foo;\n')).toEqual(['type-assertion', 'type-assertion']);
  });

  it('꺾쇠 단언 `<T>value`를 잡는다 (.ts)', () => {
    expect(kinds('a.ts', 'export const a = <string>value;\n')).toEqual(['type-assertion']);
  });

  it('.tsx 안의 JSX 표현식 내부 단언도 잡는다', () => {
    expect(kinds('a.tsx', 'export const A = () => <div>{(value as string)}</div>;\n')).toEqual(['type-assertion']);
  });

  it('위반 줄 번호를 정확히 보고한다', () => {
    expect(findViolations('a.ts', 'const ok = 1;\n\nconst bad = value as number;\n')).toEqual([{ line: 3, kind: 'type-assertion' }]);
  });

  it('import/export 별칭의 `as`와 satisfies, 문자열 속 `as`는 단언이 아니다', () => {
    const source = [
      "import { x as y } from 'z';",
      "import type { Foo as Bar } from 'z';",
      "export * as ns from 'z';",
      "export { y as w };",
      'export const s = { a: 1 } satisfies Record<string, number>;',
      "export const text = 'value as string';",
      'export const template = `x as Foo`;',
      '',
    ].join('\n');
    expect(findViolations('a.ts', source)).toEqual([]);
  });

  it('eslint-disable 계열 주석(줄/블록/next-line/line)을 잡는다', () => {
    expect(kinds('a.ts', '// eslint-disable-next-line no-console\nconsole.log(1);\n')).toEqual(['forbidden-comment']);
    expect(kinds('a.ts', '/* eslint-disable */\nexport const a = 1;\n')).toEqual(['forbidden-comment']);
    expect(kinds('a.ts', 'export const a = 1; // eslint-disable-line no-console\n')).toEqual(['forbidden-comment']);
    expect(kinds('a.ts', '/* eslint-disable no-console, no-undef */\nexport const a = 1;\n')).toEqual(['forbidden-comment']);
  });

  it('@ts-ignore / @ts-expect-error / @ts-nocheck 주석을 잡는다', () => {
    expect(kinds('a.ts', '// @ts-nocheck\nexport const a = 1;\n')).toEqual(['forbidden-comment']);
    expect(kinds('a.ts', 'const a: number = 1;\n// @ts-ignore\nconst b: number = "x";\n')).toEqual(['forbidden-comment']);
    expect(kinds('a.ts', '// @ts-expect-error: 설명이 충분히 긴 사유\nconst b: number = "x";\n')).toEqual(['forbidden-comment']);
    expect(kinds('a.ts', '/** @ts-ignore */\nconst b: number = "x";\n')).toEqual(['forbidden-comment']);
  });

  it('파일 끝, 호출 인자 안, JSX 표현식 안의 주석도 놓치지 않는다', () => {
    expect(kinds('a.ts', 'export const a = 1;\n// eslint-disable\n')).toEqual(['forbidden-comment']);
    expect(kinds('a.ts', 'foo(/* @ts-ignore */);\n')).toEqual(['forbidden-comment']);
    expect(kinds('a.tsx', 'export const A = () => (\n  <div>\n    {/* eslint-disable-next-line */}\n    <span />\n  </div>\n);\n')).toEqual([
      'forbidden-comment',
    ]);
  });

  it('주석이 아닌 문자열/템플릿/JSX 텍스트 안의 같은 글자는 위반이 아니다', () => {
    const source = [
      "export const a = 'eslint-disable';",
      'export const b = `// @ts-ignore`;',
      "export const c = '/* @ts-nocheck */';",
      'export const D = () => <p>eslint-disable @ts-expect-error</p>;',
      '',
    ].join('\n');
    expect(findViolations('a.tsx', source)).toEqual([]);
  });

  it('일반 주석과 비슷하지만 다른 문구는 위반이 아니다', () => {
    expect(findViolations('a.ts', '// 린트 규칙을 끄지 않는다 (eslint 설정 유지)\n/** ts 단언 금지 */\nexport const a = 1;\n')).toEqual([]);
  });

  it('같은 주석이 여러 번 모이더라도 한 번만 보고한다', () => {
    expect(kinds('a.ts', 'foo(1, /* eslint-disable */ 2);\n')).toEqual(['forbidden-comment']);
  });
});

describe('apps/web/src 소스 위생 (AC1.1)', () => {
  const files = existsSync(WEB_SRC) ? listSourceFiles(WEB_SRC) : [];

  it('검사 대상 소스 파일이 있다 (공허한 통과 방지)', () => {
    expect(files.length).toBeGreaterThan(0);
    expect(files.some((file) => file.endsWith('.tsx'))).toBe(true);
  });

  it('`as const`를 제외한 타입 단언이 없다', () => {
    const found = files.flatMap((file) =>
      findViolations(file, readFileSync(file, 'utf8'))
        .filter(({ kind }) => kind === 'type-assertion')
        .map(({ line }) => `${path.relative(WORKSPACE_ROOT, file)}:${String(line)}`),
    );
    expect(found).toEqual([]);
  });

  it('eslint-disable / @ts-ignore / @ts-expect-error / @ts-nocheck 주석이 없다', () => {
    const found = files.flatMap((file) =>
      findViolations(file, readFileSync(file, 'utf8'))
        .filter(({ kind }) => kind === 'forbidden-comment')
        .map(({ line }) => `${path.relative(WORKSPACE_ROOT, file)}:${String(line)}`),
    );
    expect(found).toEqual([]);
  });
});
