import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { ImageModelProfile, Result } from '@lcc/shared';
import { err, ok } from '@lcc/shared';

// make image-test 로직 (진입점과 분리해 테스트에서 spawn을 대체할 수 있게 한다)

export const PROMPT_MAX_LENGTH = 2_000;
export const IMAGE_TEST_SEED = 42;
// 제한 시간 초과 시 SIGTERM 후 SIGKILL까지의 유예
export const KILL_GRACE_MS = 5_000;

export const IMAGE_TEST_USAGE = 'usage: make image-test PROMPT="anime girl avatar, upper body"';

export function validatePrompt(value: string | undefined): Result<string, string> {
  if (value === undefined || value.trim() === '') {
    return err(`PROMPT is required\n${IMAGE_TEST_USAGE}`);
  }
  if (value.length > PROMPT_MAX_LENGTH) {
    return err(`PROMPT must be at most ${String(PROMPT_MAX_LENGTH)} characters`);
  }
  if (value.includes('\u0000')) {
    return err('PROMPT must not contain NUL characters');
  }
  return ok(value.trim());
}

export interface ImageTestCommand {
  readonly executable: string;
  readonly args: readonly string[];
  readonly outputPath: string;
  readonly timeoutMs: number;
}

// 셸을 거치지 않는 인자 배열을 만든다. 프롬프트는 `--prompt=<값>` 한 원소로 넘겨
// '-'로 시작하는 프롬프트가 argparse(mflux)에서 다른 옵션으로 해석되지 않게 한다.
export function buildImageTestCommand(input: {
  readonly profile: ImageModelProfile;
  readonly workspaceRoot: string;
  readonly blobRoot: string;
  readonly prompt: string;
  readonly now: Date;
}): ImageTestCommand {
  const stamp = input.now.toISOString().replace(/[:.]/g, '-');
  const outputPath = path.join(input.blobRoot, 'tmp', `image-test-${stamp}.png`);
  return {
    executable: path.resolve(input.workspaceRoot, input.profile.executable),
    args: [...input.profile.args, `--prompt=${input.prompt}`, '--seed', String(IMAGE_TEST_SEED), '--output', outputPath],
    outputPath,
    timeoutMs: input.profile.timeout_ms,
  };
}

export async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export type SpawnFn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

export interface RunResult {
  readonly exitCode: number;
  readonly timedOut: boolean;
}

// 자식 프로세스를 실행하고 종료 코드를 전달한다. 제한 시간 초과 시 SIGTERM, 5초 후 SIGKILL.
export async function runImageTestCommand(
  command: ImageTestCommand,
  spawnFn: SpawnFn = spawn,
  killGraceMs: number = KILL_GRACE_MS,
): Promise<RunResult> {
  await mkdir(path.dirname(command.outputPath), { recursive: true });
  return new Promise<RunResult>((resolve) => {
    const child = spawnFn(command.executable, [...command.args], { shell: false, stdio: 'inherit' });
    let timedOut = false;
    let killTimer: NodeJS.Timeout | undefined;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        child.kill('SIGKILL');
      }, killGraceMs);
    }, command.timeoutMs);

    const finish = (exitCode: number): void => {
      clearTimeout(timeoutTimer);
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
      }
      resolve({ exitCode, timedOut });
    };
    child.once('error', () => {
      finish(127);
    });
    child.once('exit', (code, signal) => {
      finish(code ?? (signal === null ? 1 : 128 + signalNumber(signal)));
    });
  });
}

// 시그널로 종료되면 셸 관례대로 128 + 시그널 번호를 종료 코드로 쓴다
function signalNumber(signal: NodeJS.Signals): number {
  return os.constants.signals[signal];
}
