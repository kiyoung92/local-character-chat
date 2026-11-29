import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';

import { z } from 'zod';

// db CLI 전용 최소 환경 로더. @lcc/db가 @lcc/adapters에 의존하지 않도록 DATABASE_URL만 검증한다.
// 오류 메시지에 환경 변수 값을 절대 포함하지 않는다.

const DatabaseUrlSchema = z
  .url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// or postgresql:// URL' })
  .min(1);

const DbCliEnvSchema = z.object({ DATABASE_URL: DatabaseUrlSchema });

// pnpm-workspace.yaml이 있는 디렉터리를 위로 올라가며 찾는다
function findWorkspaceRoot(start: string): string | undefined {
  let current = path.resolve(start);
  for (;;) {
    if (existsSync(path.join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

// .env(있으면)와 process.env를 병합한다. process.env가 우선이며 process.env는 변경하지 않는다.
// .env를 읽거나 해석하지 못하면 원인 오류(스택/파일 내용 포함 가능) 대신 고정 메시지를 돌려준다.
type MergedEnvResult =
  | { readonly ok: true; readonly env: Record<string, string | undefined> }
  | { readonly ok: false; readonly message: string };

function readMergedEnv(): MergedEnvResult {
  const root = findWorkspaceRoot(import.meta.dirname);
  const fileEnv: Record<string, string | undefined> = {};
  if (root !== undefined) {
    const envPath = path.join(root, '.env');
    if (existsSync(envPath)) {
      try {
        Object.assign(fileEnv, parseEnv(readFileSync(envPath, 'utf8')));
      } catch (error: unknown) {
        // 오류 코드(EACCES 등)만 남기고 메시지/값은 출력하지 않는다
        const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? ` (${error.code})` : '';
        return { ok: false, message: `cannot read or parse .env${code}` };
      }
    }
  }
  return { ok: true, env: { ...fileEnv, ...process.env } };
}

export type DatabaseUrlResult = { readonly ok: true; readonly url: string } | { readonly ok: false; readonly message: string };

export function loadDatabaseUrl(): DatabaseUrlResult {
  const merged = readMergedEnv();
  if (!merged.ok) {
    return { ok: false, message: merged.message };
  }
  const parsed = DbCliEnvSchema.safeParse(merged.env);
  if (parsed.success) {
    return { ok: true, url: parsed.data.DATABASE_URL };
  }
  const reasons = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
  return { ok: false, message: `invalid environment: ${reasons.join('; ')}` };
}

// 연결 오류 메시지에서 URL 형태 문자열(자격 증명 포함 가능)을 가린다
// drizzle의 쿼리 오류는 SQL/파라미터를 담은 래퍼이므로 원인(cause) 오류 메시지를 우선 쓴다
export function sanitizeErrorMessage(error: unknown): string {
  const root = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const message = root instanceof Error ? root.message : 'unknown error';
  const code = root instanceof Error && 'code' in root && typeof root.code === 'string' ? ` (${root.code})` : '';
  return `${message}${code}`.replace(/postgres(ql)?:\/\/\S+/gi, 'postgres://***');
}
