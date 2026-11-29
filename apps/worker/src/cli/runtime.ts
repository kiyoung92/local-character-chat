import { findWorkspaceRoot, loadRuntimeEnv, parseServerEnv } from '@lcc/adapters';
import type { RawEnv, ServerEnv } from '@lcc/adapters';
import { err, ok } from '@lcc/shared';
import type { Result } from '@lcc/shared';

// CLI 공통: 워크스페이스 루트 탐색 + .env 병합 + 서버 env 검증 (값은 출력하지 않는다)
export interface CliRuntime {
  readonly env: ServerEnv;
  // .env와 process.env를 병합한 원본 (PROMPT 등 CLI 전용 변수 조회용)
  readonly rawEnv: RawEnv;
}

export function loadCliRuntime(start: string): Result<CliRuntime, string> {
  const workspaceRoot = findWorkspaceRoot(start);
  if (workspaceRoot === undefined) {
    return err('cannot find the workspace root (pnpm-workspace.yaml)');
  }
  const rawEnv = loadRuntimeEnv(workspaceRoot);
  if (!rawEnv.ok) {
    return err(rawEnv.error.message);
  }
  const env = parseServerEnv(rawEnv.value, workspaceRoot);
  if (!env.ok) {
    return err(env.error.message);
  }
  return ok({ env: env.value, rawEnv: rawEnv.value });
}
