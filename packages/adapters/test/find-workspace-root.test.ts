import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { WORKSPACE_MARKER, findWorkspaceRoot } from '../src/index.js';
import { WORKSPACE_ROOT, makeTempDir, registerTempDirCleanup } from './support.js';

registerTempDirCleanup();

describe('findWorkspaceRoot', () => {
  it('저장소 안의 하위 디렉터리에서 실제 워크스페이스 루트를 찾는다', () => {
    expect(findWorkspaceRoot(import.meta.dirname)).toBe(WORKSPACE_ROOT);
    expect(findWorkspaceRoot(WORKSPACE_ROOT)).toBe(WORKSPACE_ROOT);
  });

  it('마커 파일이 있는 가장 가까운 상위 디렉터리를 돌려준다', async () => {
    const root = await makeTempDir();
    const nested = path.join(root, 'a', 'b', 'c');
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(root, WORKSPACE_MARKER), 'packages: []\n');

    expect(findWorkspaceRoot(nested)).toBe(root);
  });

  it('여러 개 있으면 더 가까운 쪽을 우선한다', async () => {
    const root = await makeTempDir();
    const inner = path.join(root, 'inner');
    await mkdir(inner);
    await writeFile(path.join(root, WORKSPACE_MARKER), '');
    await writeFile(path.join(inner, WORKSPACE_MARKER), '');

    expect(findWorkspaceRoot(inner)).toBe(inner);
  });

  it('마커가 없으면 undefined를 돌려준다', async () => {
    const root = await makeTempDir();
    // 시스템 임시 디렉터리 위쪽에 마커가 없다는 전제 (루트까지 올라가도 찾지 못한다)
    expect(findWorkspaceRoot(root)).toBeUndefined();
  });
});
