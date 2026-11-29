import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

import { err, ok } from '@lcc/shared';
import type { Result } from '@lcc/shared';

// .env 파일 로더 (dotenv 미사용). process.env는 절대 변경하지 않고 병합된 새 객체를 돌려준다.

export type RawEnv = Readonly<Record<string, string | undefined>>;

export interface EnvFileError {
  readonly kind: 'env_file_unreadable';
  readonly message: string;
}

// 파일이 없으면 빈 객체를 반환한다. 파싱 결과의 값은 오류 메시지에 포함하지 않는다.
export function readEnvFile(filePath: string): Result<RawEnv, EnvFileError> {
  if (!existsSync(filePath)) {
    return ok({});
  }
  try {
    return ok(parseEnv(readFileSync(filePath, 'utf8')));
  } catch (error: unknown) {
    const reason = error instanceof Error && 'code' in error ? String(error.code) : 'read failed';
    return err({ kind: 'env_file_unreadable', message: `cannot read ${path.basename(filePath)} (${reason})` });
  }
}

// 우선순위: process 환경 변수 > .env 파일
export function mergeEnv(fileEnv: RawEnv, processEnv: RawEnv): RawEnv {
  return { ...fileEnv, ...processEnv };
}

// 워크스페이스 루트의 .env와 process.env를 병합한다 (엔트리포인트 전용, 테스트는 명시적 레코드를 쓴다)
export function loadRuntimeEnv(workspaceRoot: string, processEnv: RawEnv = process.env): Result<RawEnv, EnvFileError> {
  const fileEnv = readEnvFile(path.join(workspaceRoot, '.env'));
  if (!fileEnv.ok) {
    return fileEnv;
  }
  return ok(mergeEnv(fileEnv.value, processEnv));
}
