import { fileURLToPath } from 'node:url';

// 워크스페이스 패키지를 dist가 아닌 소스(src)로 해석해 테스트 전에 빌드하지 않아도 되게 한다.
// 빌드 산출물(dist) 검증은 별도의 *.int.test.ts 스모크 테스트가 담당한다.
const WORKSPACE_PACKAGE_DIRS = {
  '@lcc/shared': 'packages/shared',
  '@lcc/core': 'packages/core',
  '@lcc/db': 'packages/db',
  '@lcc/adapters': 'packages/adapters',
  '@lcc/testing': 'packages/testing',
} as const;

export const workspaceAliases: readonly { readonly find: string; readonly replacement: string }[] = Object.entries(
  WORKSPACE_PACKAGE_DIRS,
).map(([name, dir]) => ({
  find: name,
  replacement: fileURLToPath(new URL(`${dir}/src/index.ts`, import.meta.url)),
}));

// 통합 테스트(컨테이너 기동 포함) 공통 설정: 파일 단위 직렬 실행과 긴 타임아웃
export const integrationTestSettings = {
  fileParallelism: false,
  testTimeout: 120_000,
  hookTimeout: 180_000,
} as const;
