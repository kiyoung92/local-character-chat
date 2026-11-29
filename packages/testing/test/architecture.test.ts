import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// 패키지 의존 방향과 브라우저 호환 규칙을 소스 수준에서 검증한다 (ESLint 규칙과 이중 방어)

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

// package.json의 dependencies 키 목록 (zod 의존 없이 직접 좁힌다)
function readDependencies(packageDir: string): string[] {
  const text = readFileSync(path.join(WORKSPACE_ROOT, packageDir, 'package.json'), 'utf8');
  const manifest: unknown = JSON.parse(text);
  if (typeof manifest !== 'object' || manifest === null || !('dependencies' in manifest)) {
    return [];
  }
  const { dependencies } = manifest;
  if (typeof dependencies !== 'object' || dependencies === null) {
    return [];
  }
  return Object.keys(dependencies).sort();
}

// src 아래의 모든 .ts 파일 경로 (재귀)
function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return listSourceFiles(fullPath);
    }
    return entry.name.endsWith('.ts') ? [fullPath] : [];
  });
}

function importsMatching(packageDir: string, pattern: RegExp): string[] {
  const files = listSourceFiles(path.join(WORKSPACE_ROOT, packageDir, 'src'));
  return files.filter((file) => pattern.test(readFileSync(file, 'utf8'))).map((file) => path.relative(WORKSPACE_ROOT, file));
}

describe('패키지 의존 방향', () => {
  it('@lcc/core의 런타임 의존성은 @lcc/shared뿐이다', () => {
    expect(readDependencies('packages/core')).toEqual(['@lcc/shared']);
  });

  it('@lcc/shared는 zod와 uuid 외에 의존하지 않는다', () => {
    expect(readDependencies('packages/shared')).toEqual(['uuid', 'zod']);
  });

  it('@lcc/web은 워크스페이스 패키지 중 @lcc/shared만 의존한다', () => {
    const workspaceDeps = readDependencies('apps/web').filter((name) => name.startsWith('@lcc/'));
    expect(workspaceDeps).toEqual(['@lcc/shared']);
  });

  for (const packageDir of ['packages/shared', 'packages/core']) {
    it(`${packageDir}/src는 node:* 모듈을 import하지 않는다 (브라우저 호환)`, () => {
      expect(importsMatching(packageDir, /from\s+['"]node:|require\(['"]node:|import\(['"]node:/)).toEqual([]);
    });
  }

  it('@lcc/shared/src는 다른 워크스페이스 패키지를 import하지 않는다', () => {
    expect(importsMatching('packages/shared', /from\s+['"]@lcc\//)).toEqual([]);
  });

  it('운영 코드(src)는 @lcc/testing을 import하지 않는다', () => {
    for (const packageDir of ['packages/shared', 'packages/core', 'packages/db', 'packages/adapters', 'apps/api', 'apps/worker', 'apps/web']) {
      expect(importsMatching(packageDir, /from\s+['"]@lcc\/testing/), packageDir).toEqual([]);
    }
  });
});

describe('@lcc/core 포트 파일', () => {
  it('설계 문서 §4의 포트 18종과 공통 오류 파일이 있다', () => {
    const files = readdirSync(path.join(WORKSPACE_ROOT, 'packages/core/src/ports'))
      .filter((name) => name.endsWith('.ts'))
      .sort();
    expect(files).toEqual(
      [
        'blob-storage',
        'character-search',
        'current-user',
        'embedding-provider',
        'errors',
        'event-bus',
        'event-consumer',
        'generation-buffer',
        'image-generator',
        'llm-provider',
        'message-repository',
        'outbox-relay',
        'reranker',
        'safety-classifier',
        'safety-filter',
        'settings-store',
        'tokenizer',
        'tracer',
        'vector-store',
      ].map((name) => `${name}.ts`),
    );
  });
});
