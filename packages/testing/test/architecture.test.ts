import { existsSync, readFileSync, readdirSync } from 'node:fs';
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

// src 아래의 모든 .ts/.tsx 파일 경로 (재귀)
function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return listSourceFiles(fullPath);
    }
    return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [fullPath] : [];
  });
}

// 워크스페이스 패키지 매니페스트 경로 (루트, apps/*, packages/*; pnpm-workspace.yaml의 패턴과 같다)
function listManifestPaths(): string[] {
  const nested = ['apps', 'packages'].flatMap((group) =>
    readdirSync(path.join(WORKSPACE_ROOT, group), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(WORKSPACE_ROOT, group, entry.name, 'package.json')),
  );
  return [path.join(WORKSPACE_ROOT, 'package.json'), ...nested.filter((manifestPath) => existsSync(manifestPath))];
}

// dependencies/devDependencies/optionalDependencies/peerDependencies의 이름 -> 버전 명세
function readDependencySpecs(manifestPath: string): { readonly name: string; readonly spec: string }[] {
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (typeof manifest !== 'object' || manifest === null) {
    return [];
  }
  return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap((field) => {
    const section: unknown = Reflect.get(manifest, field);
    if (typeof section !== 'object' || section === null) {
      return [];
    }
    return Object.entries(section).flatMap(([name, spec]) => (typeof spec === 'string' ? [{ name: `${field}:${name}`, spec }] : []));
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

describe('의존성 버전 고정', () => {
  it('모든 워크스페이스 package.json의 의존성은 정확한 x.y.z 버전이거나 workspace:*이다', () => {
    const manifestPaths = listManifestPaths();
    // 탐색이 비어 검증이 공허해지는 것을 막는다
    expect(manifestPaths.length).toBeGreaterThanOrEqual(8);

    const violations = manifestPaths.flatMap((manifestPath) =>
      readDependencySpecs(manifestPath)
        .filter(({ spec }) => spec !== 'workspace:*' && !/^\d+\.\d+\.\d+$/.test(spec))
        .map(({ name, spec }) => `${path.relative(WORKSPACE_ROOT, manifestPath)} ${name}@${spec}`),
    );

    expect(violations).toEqual([]);
  });

  it('apps/web의 의존성이 실제로 검사 대상에 포함된다 (공허한 통과 방지)', () => {
    const names = readDependencySpecs(path.join(WORKSPACE_ROOT, 'apps/web/package.json')).map(({ name }) => name);
    expect(names).toContain('dependencies:@lcc/shared');
    expect(names).toContain('dependencies:react');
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
