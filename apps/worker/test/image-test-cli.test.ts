import { ChildProcess } from 'node:child_process';
import type { SpawnOptions } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ImageModelProfileSchema } from '@lcc/shared';
import type { ImageModelProfile } from '@lcc/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  IMAGE_TEST_SEED,
  IMAGE_TEST_USAGE,
  KILL_GRACE_MS,
  PROMPT_MAX_LENGTH,
  buildImageTestCommand,
  isExecutable,
  runImageTestCommand,
  validatePrompt,
} from '../src/cli/image-test-command.js';
import type { ImageTestCommand } from '../src/cli/image-test-command.js';

// AC23: PROMPT 검증, 정확한 인자 배열, shell:false, 종료 코드/타임아웃 처리 (spawn은 대역으로 대체)

const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lcc-worker-image-'));
  tempDirs.push(dir);
  return dir;
}

function profile(overrides: Record<string, unknown> = {}): ImageModelProfile {
  return ImageModelProfileSchema.parse({
    id: 'flux2-klein-4b',
    kind: 'image',
    provider: 'mflux',
    executable: 'tools/image-gen/.venv/bin/mflux-generate-flux2',
    args: ['--model', 'flux2-klein-4b', '--quantize', '4', '--steps', '4', '--width', '768', '--height', '768'],
    timeout_ms: 300_000,
    ...overrides,
  });
}

describe('validatePrompt', () => {
  it('undefined, 빈 문자열, 공백뿐인 값은 사용법을 담아 거부한다', () => {
    for (const value of [undefined, '', '   ', '\n\t ']) {
      const result = validatePrompt(value);
      expect(result.ok, JSON.stringify(value)).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain('PROMPT is required');
        expect(result.error).toContain(IMAGE_TEST_USAGE);
      }
    }
  });

  it('2000자를 넘으면 거부하고 정확히 2000자는 허용한다', () => {
    expect(PROMPT_MAX_LENGTH).toBe(2000);
    const tooLong = validatePrompt('a'.repeat(2001));
    expect(tooLong).toEqual({ ok: false, error: 'PROMPT must be at most 2000 characters' });
    expect(validatePrompt('a'.repeat(2000)).ok).toBe(true);
  });

  it('NUL 문자가 있으면 거부한다', () => {
    expect(validatePrompt('anime\u0000girl')).toEqual({ ok: false, error: 'PROMPT must not contain NUL characters' });
  });

  it('올바른 값은 앞뒤 공백을 제거해 돌려준다', () => {
    expect(validatePrompt('  anime girl avatar, upper body \n')).toEqual({ ok: true, value: 'anime girl avatar, upper body' });
  });

  it('셸 메타문자는 그대로 보존한다 (셸을 거치지 않으므로 이스케이프하지 않는다)', () => {
    const prompt = `a "quoted" $(whoami) \`id\` ; rm -rf / && echo 'x' | cat > /tmp/x`;
    expect(validatePrompt(prompt)).toEqual({ ok: true, value: prompt });
  });

  it('한글과 이모지 같은 비 ASCII 문자도 허용한다', () => {
    expect(validatePrompt('애니메이션 소녀 아바타 😀')).toEqual({ ok: true, value: '애니메이션 소녀 아바타 😀' });
  });
});

describe('buildImageTestCommand', () => {
  const now = new Date('2026-11-29T01:02:03.456Z');

  it('프로필 인자 뒤에 --prompt, --seed 42, --output 순서의 정확한 인자 배열을 만든다', () => {
    const command = buildImageTestCommand({
      profile: profile(),
      workspaceRoot: '/work/space',
      blobRoot: '/work/space/data',
      prompt: 'anime girl avatar',
      now,
    });

    const outputPath = '/work/space/data/tmp/image-test-2026-11-29T01-02-03-456Z.png';
    expect(command).toEqual({
      executable: '/work/space/tools/image-gen/.venv/bin/mflux-generate-flux2',
      args: [
        '--model',
        'flux2-klein-4b',
        '--quantize',
        '4',
        '--steps',
        '4',
        '--width',
        '768',
        '--height',
        '768',
        '--prompt=anime girl avatar',
        '--seed',
        '42',
        '--output',
        outputPath,
      ],
      outputPath,
      timeoutMs: 300_000,
    });
    expect(IMAGE_TEST_SEED).toBe(42);
  });

  it('프롬프트는 공백/따옴표/메타문자가 있어도 단일 인자로 전달된다', () => {
    const prompt = 'a "b" $(c) ; d && e';
    const command = buildImageTestCommand({ profile: profile({ args: [] }), workspaceRoot: '/w', blobRoot: '/w/data', prompt, now });

    // 값을 `--prompt=<prompt>` 한 인자로 붙여 보내므로 별도 인자로 나뉘지 않는다
    expect(command.args).toContain(`--prompt=${prompt}`);
    expect(command.args).not.toContain('--prompt');
    expect(command.args.filter((arg) => arg.includes(prompt))).toHaveLength(1);
  });

  it('`-`로 시작하는 프롬프트도 옵션으로 해석되지 않도록 --prompt=<값> 한 인자로 전달된다', () => {
    for (const prompt of ['--steps 99', '-h', '--seed=1', '-']) {
      const command = buildImageTestCommand({ profile: profile({ args: [] }), workspaceRoot: '/w', blobRoot: '/w/data', prompt, now });
      expect(command.args).toContain(`--prompt=${prompt}`);
      // 프롬프트 값이 독립된 인자(옵션처럼 보이는 인자)로 나타나지 않는다
      expect(command.args).not.toContain(prompt);
      expect(command.args.filter((arg) => arg.startsWith('--prompt'))).toEqual([`--prompt=${prompt}`]);
    }
  });

  it('절대 경로 실행 파일은 그대로 쓰고 출력 파일 이름의 콜론/마침표를 대시로 바꾼다', () => {
    const command = buildImageTestCommand({
      profile: profile({ executable: '/opt/mflux/bin/gen' }),
      workspaceRoot: '/w',
      blobRoot: '/w/data',
      prompt: 'p',
      now,
    });
    expect(command.executable).toBe('/opt/mflux/bin/gen');
    expect(path.basename(command.outputPath)).toBe('image-test-2026-11-29T01-02-03-456Z.png');
    expect(path.basename(command.outputPath)).not.toMatch(/[:.](?!png$)/);
  });

  it('프로필의 args 배열을 변경하지 않는다', () => {
    const source = profile();
    const before = [...source.args];
    buildImageTestCommand({ profile: source, workspaceRoot: '/w', blobRoot: '/w/data', prompt: 'p', now });
    expect(source.args).toEqual(before);
  });
});

// spawn 대역: 종료 코드를 직접 내보낼 수 있는 가짜 자식 프로세스
class FakeChild extends ChildProcess {
  readonly signals: NodeJS.Signals[] = [];

  override kill(signal?: NodeJS.Signals | number): boolean {
    this.signals.push(typeof signal === 'string' ? signal : 'SIGTERM');
    return true;
  }

  finish(code: number | null, signal: NodeJS.Signals | null = null): void {
    this.emit('exit', code, signal);
  }
}

interface SpawnRecord {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions;
}

function fakeSpawn(): { readonly spawnFn: (command: string, args: readonly string[], options: SpawnOptions) => FakeChild; readonly calls: SpawnRecord[]; readonly children: FakeChild[] } {
  const calls: SpawnRecord[] = [];
  const children: FakeChild[] = [];
  return {
    calls,
    children,
    spawnFn: (command, args, options) => {
      calls.push({ command, args, options });
      const child = new FakeChild();
      children.push(child);
      return child;
    },
  };
}

function commandIn(blobRoot: string, timeoutMs = 300_000): ImageTestCommand {
  return buildImageTestCommand({
    profile: profile({ timeout_ms: timeoutMs }),
    workspaceRoot: '/w',
    blobRoot,
    prompt: 'anime girl',
    now: new Date('2026-11-29T00:00:00Z'),
  });
}

// spawn이 호출될 때까지 이벤트 루프를 돌린다 (mkdir 같은 실제 I/O 대기)
async function untilSpawned(children: readonly FakeChild[]): Promise<FakeChild> {
  for (let i = 0; i < 200; i += 1) {
    const child = children[0];
    if (child !== undefined) {
      return child;
    }
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  throw new Error('spawn was not called');
}

describe('runImageTestCommand', () => {
  it('셸 없이(shell:false) stdio를 상속해 실행 파일과 인자 배열 그대로 spawn한다', async () => {
    const blobRoot = await makeTempDir();
    const command = commandIn(blobRoot);
    const { spawnFn, calls, children } = fakeSpawn();

    const running = runImageTestCommand(command, spawnFn);
    (await untilSpawned(children)).finish(0);
    await running;

    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe(command.executable);
    expect(calls[0]?.args).toEqual(command.args);
    expect(calls[0]?.options).toEqual({ shell: false, stdio: 'inherit' });
  });

  it('출력 디렉터리(<BLOB_ROOT>/tmp)를 만든 뒤 실행한다', async () => {
    const blobRoot = await makeTempDir();
    const command = commandIn(blobRoot);
    const { spawnFn, children } = fakeSpawn();

    const running = runImageTestCommand(command, spawnFn);
    (await untilSpawned(children)).finish(0);
    await running;

    expect((await stat(path.join(blobRoot, 'tmp'))).isDirectory()).toBe(true);
  });

  it('자식의 종료 코드를 그대로 전달한다', async () => {
    const blobRoot = await makeTempDir();
    for (const code of [0, 1, 3, 42]) {
      const { spawnFn, children } = fakeSpawn();
      const running = runImageTestCommand(commandIn(blobRoot), spawnFn);
      (await untilSpawned(children)).finish(code);
      expect(await running, String(code)).toEqual({ exitCode: code, timedOut: false });
    }
  });

  it('시그널로 종료되면 128 + 시그널 번호를 종료 코드로 쓴다', async () => {
    const blobRoot = await makeTempDir();
    const { spawnFn, children } = fakeSpawn();
    const running = runImageTestCommand(commandIn(blobRoot), spawnFn);

    (await untilSpawned(children)).finish(null, 'SIGKILL');

    expect(await running).toEqual({ exitCode: 128 + 9, timedOut: false });
  });

  it('실행 파일을 spawn할 수 없으면(error 이벤트) 127을 돌려준다', async () => {
    const blobRoot = await makeTempDir();
    const { spawnFn, children } = fakeSpawn();
    const running = runImageTestCommand(commandIn(blobRoot), spawnFn);

    (await untilSpawned(children)).emit('error', new Error('spawn ENOENT'));

    expect(await running).toEqual({ exitCode: 127, timedOut: false });
  });

  it('제한 시간이 지나면 SIGTERM, 유예 후에도 살아 있으면 SIGKILL을 보낸다', async () => {
    const blobRoot = await makeTempDir();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { spawnFn, children } = fakeSpawn();

    const running = runImageTestCommand(commandIn(blobRoot, 1_000), spawnFn, 200);
    const child = await untilSpawned(children);

    vi.advanceTimersByTime(999);
    expect(child.signals).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(child.signals).toEqual(['SIGTERM']);
    vi.advanceTimersByTime(199);
    expect(child.signals).toEqual(['SIGTERM']);
    vi.advanceTimersByTime(1);
    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);

    child.finish(null, 'SIGKILL');
    expect(await running).toEqual({ exitCode: 137, timedOut: true });
  });

  it('SIGTERM에 정상 종료하면 SIGKILL을 보내지 않고 timedOut만 표시한다', async () => {
    const blobRoot = await makeTempDir();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { spawnFn, children } = fakeSpawn();

    const running = runImageTestCommand(commandIn(blobRoot, 1_000), spawnFn, 200);
    const child = await untilSpawned(children);
    vi.advanceTimersByTime(1_000);
    child.finish(null, 'SIGTERM');
    vi.advanceTimersByTime(10_000);

    expect(await running).toEqual({ exitCode: 143, timedOut: true });
    expect(child.signals).toEqual(['SIGTERM']);
  });

  it('제한 시간 안에 끝나면 타이머를 정리해 이후 kill이 발생하지 않는다', async () => {
    const blobRoot = await makeTempDir();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { spawnFn, children } = fakeSpawn();

    const running = runImageTestCommand(commandIn(blobRoot, 1_000), spawnFn);
    const child = await untilSpawned(children);
    child.finish(0);
    await running;
    vi.advanceTimersByTime(60_000);

    expect(child.signals).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('SIGKILL 유예 기본값은 5초다', () => {
    expect(KILL_GRACE_MS).toBe(5_000);
  });
});

describe('isExecutable', () => {
  it('없는 파일과 디렉터리가 아닌 경로는 false다', async () => {
    const dir = await makeTempDir();
    expect(await isExecutable(path.join(dir, 'missing'))).toBe(false);
  });

  it('실행 권한이 있는 파일(node 실행 파일)은 true다', async () => {
    expect(await isExecutable(process.execPath)).toBe(true);
  });
});
