import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

// docker compose / git 실제 해석 결과로 프로필과 .gitignore 규칙을 확인한다 (컨테이너는 띄우지 않는다)

const run = promisify(execFile);
const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const TIMEOUT_MS = 30_000;

// compose 보간에 필요한 변수만 직접 지정한다 (개발자의 .env 값은 쓰지 않는다)
const COMPOSE_ENV = {
  PATH: process.env['PATH'] ?? '',
  HOME: process.env['HOME'] ?? '',
  POSTGRES_USER: 'example_user',
  POSTGRES_PASSWORD: 'example_password',
  POSTGRES_DB: 'example_db',
};

async function composeServices(...args: string[]): Promise<string[]> {
  const { stdout } = await run('docker', ['compose', ...args, 'config', '--services'], { cwd: WORKSPACE_ROOT, env: COMPOSE_ENV });
  return stdout.split('\n').filter((line) => line !== '').sort();
}

async function isGitIgnored(relativePath: string): Promise<boolean> {
  try {
    await run('git', ['check-ignore', '-q', '--no-index', relativePath], { cwd: WORKSPACE_ROOT });
    return true;
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 1) {
      return false;
    }
    throw error;
  }
}

describe('docker compose 프로필 (docker compose config --services)', () => {
  it('기본 프로필에는 postgres와 kafka만 있다', { timeout: TIMEOUT_MS }, async () => {
    expect(await composeServices()).toEqual(['kafka', 'postgres']);
  });

  it('--profile tools를 주면 kafka-ui가 추가된다', { timeout: TIMEOUT_MS }, async () => {
    expect(await composeServices('--profile', 'tools')).toEqual(['kafka', 'kafka-ui', 'postgres']);
  });
});

describe('.gitignore 규칙 (git check-ignore)', () => {
  it('루트의 data/ 아래 파일은 무시한다', { timeout: TIMEOUT_MS }, async () => {
    expect(await isGitIgnored('data/blobs/aa/bb.png')).toBe(true);
    expect(await isGitIgnored('data/tmp/image-test.png')).toBe(true);
  });

  it('패키지 안의 data 디렉터리와 소스 경로는 무시하지 않는다 (/data/는 루트만)', { timeout: TIMEOUT_MS }, async () => {
    expect(await isGitIgnored('packages/db/src/data/fixture.ts')).toBe(false);
    expect(await isGitIgnored('apps/web/src/data/x.ts')).toBe(false);
  });

  it('.env는 무시하고 .env.example은 추적한다', { timeout: TIMEOUT_MS }, async () => {
    expect(await isGitIgnored('.env')).toBe(true);
    expect(await isGitIgnored('.env.example')).toBe(false);
  });
});
