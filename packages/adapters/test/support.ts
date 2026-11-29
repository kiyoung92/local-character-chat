import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach } from 'vitest';

// 이 패키지 테스트가 공유하는 헬퍼

// 저장소 루트 (packages/adapters/test -> 세 단계 위)
export const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

const tempDirs: string[] = [];

// 테스트 종료 후 자동 삭제되는 임시 디렉터리를 만든다
export async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lcc-adapters-'));
  tempDirs.push(dir);
  return dir;
}

export function registerTempDirCleanup(): void {
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });
}
