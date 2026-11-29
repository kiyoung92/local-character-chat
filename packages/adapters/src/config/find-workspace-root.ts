import { existsSync } from 'node:fs';
import path from 'node:path';

// pnpm-workspace.yaml이 있는 디렉터리(워크스페이스 루트)를 start에서 위로 올라가며 찾는다
export const WORKSPACE_MARKER = 'pnpm-workspace.yaml';

export function findWorkspaceRoot(start: string): string | undefined {
  let current = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(current, WORKSPACE_MARKER))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}
