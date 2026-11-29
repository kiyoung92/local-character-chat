import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { WORKSPACE_ROOT, distEntry, runNode, serverEnv } from '@lcc/testing';
import { afterEach, describe, expect, it } from 'vitest';

// AC23: make image-test (dist/cli/image-test.js): PROMPT 검증, venv 없음 안내, 가짜 mflux로 인자/종료 코드 전달 검증

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lcc-image-test-'));
  tempDirs.push(dir);
  return dir;
}

const entry = (): string => distEntry('apps/worker/dist/cli/image-test.js');

// executable만 바꾼 models.yaml을 만든다
async function writeModelsYaml(dir: string, executable: string, args: readonly string[] = ['--model', 'fake']): Promise<string> {
  const file = path.join(dir, 'models.yaml');
  await writeFile(
    file,
    `defaults: { chat: qwen3-8b, summarize: qwen3-8b, embed: bge-m3, image: fake-image }
profiles:
  - id: qwen3-8b
    kind: chat
    provider: ollama
    model: qwen3:8b
    purposes: [chat, summarize]
    num_ctx: 16384
    options: { temperature: 0.8, top_p: 0.9, top_k: 20, repeat_penalty: 1.05 }
    tokenizer: Qwen/Qwen3-8B
    license: Apache-2.0
    commercial_use: true
  - { id: bge-m3, kind: embed, provider: ollama, model: bge-m3, dim: 1024 }
  - id: fake-image
    kind: image
    provider: mflux
    executable: ${JSON.stringify(executable)}
    args: ${JSON.stringify(args)}
    timeout_ms: 20000
`,
  );
  return file;
}

function cliEnv(overrides: Record<string, string>): Record<string, string> {
  return serverEnv({ DATABASE_URL: 'postgres://example_user:example_password@127.0.0.1:1/example_db', ...overrides });
}

describe('PROMPT 검증', () => {
  it('PROMPT가 없으면 종료 코드 2와 사용법을 출력한다', async () => {
    const result = await runNode(entry(), cliEnv({}));

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('PROMPT is required');
    expect(result.stderr).toContain('usage: make image-test PROMPT=');
  });

  it('PROMPT가 공백뿐이면 거부한다', async () => {
    const result = await runNode(entry(), cliEnv({ PROMPT: '   ' }));
    expect(result.exitCode).toBe(2);
  });

  it('PROMPT가 2000자를 넘으면 거부한다', async () => {
    const result = await runNode(entry(), cliEnv({ PROMPT: 'a'.repeat(2001) }));

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain('at most 2000 characters');
  });

  it('잘못된 환경 변수면 PROMPT를 보기 전에 종료 코드 1이다', async () => {
    const result = await runNode(entry(), cliEnv({ PROMPT: 'ok', API_PORT: 'abc' }));

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('API_PORT');
  });
});

describe('실행 파일(venv)이 없을 때', () => {
  it('종료 코드 1과 make setup 안내를 출력한다', async () => {
    const dir = await makeTempDir();
    const models = await writeModelsYaml(dir, path.join(dir, 'does-not-exist', 'mflux'));

    const result = await runNode(entry(), cliEnv({ PROMPT: 'anime girl', MODELS_CONFIG_PATH: models, BLOB_ROOT: dir }));

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('not found or not executable');
    expect(result.stderr).toContain('run make setup');
  });

  it('실행 권한이 없는 파일도 같은 안내를 출력한다', async () => {
    const dir = await makeTempDir();
    const script = path.join(dir, 'not-executable');
    await writeFile(script, '#!/bin/sh\nexit 0\n');
    await chmod(script, 0o644);
    const models = await writeModelsYaml(dir, script);

    const result = await runNode(entry(), cliEnv({ PROMPT: 'anime girl', MODELS_CONFIG_PATH: models, BLOB_ROOT: dir }));

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('run make setup');
  });
});

// 받은 인자를 NUL로 구분해 파일에 기록하는 가짜 mflux
const FAKE_MFLUX = `#!/bin/sh
for arg in "$@"; do printf '%s\\0' "$arg"; done > "$ARGS_FILE"
exit "\${FAKE_EXIT:-0}"
`;

describe('가짜 mflux 실행', () => {
  async function setup(): Promise<{ readonly dir: string; readonly models: string; readonly argsFile: string }> {
    const dir = await makeTempDir();
    const script = path.join(dir, 'fake-mflux.sh');
    await writeFile(script, FAKE_MFLUX);
    await chmod(script, 0o755);
    const models = await writeModelsYaml(dir, script, ['--model', 'fake', '--steps', '4']);
    return { dir, models, argsFile: path.join(dir, 'args.bin') };
  }

  async function recordedArgs(file: string): Promise<string[]> {
    return (await readFile(file, 'utf8')).split('\u0000').slice(0, -1);
  }

  it('models.yaml의 인자 뒤에 --prompt/--seed 42/--output을 붙여 셸 없이 실행하고 PNG 경로를 알린다', async () => {
    const { dir, models, argsFile } = await setup();

    const result = await runNode(entry(), cliEnv({ PROMPT: 'anime girl avatar', MODELS_CONFIG_PATH: models, BLOB_ROOT: dir, ARGS_FILE: argsFile }));

    expect(result.exitCode, result.stderr).toBe(0);
    const args = await recordedArgs(argsFile);
    expect(args.slice(0, 6)).toEqual(['--model', 'fake', '--steps', '4', '--prompt=anime girl avatar', '--seed']);
    expect(args[6]).toBe('42');
    expect(args[7]).toBe('--output');
    expect(args).toHaveLength(9);
    expect(args[8]).toMatch(new RegExp(`^${dir.replaceAll('/', '\\/')}\\/tmp\\/image-test-.+\\.png$`));
    expect(result.stdout).toContain(`image-test: wrote ${args[8] ?? ''}`);
    // 출력 디렉터리가 만들어진다
    expect((await stat(path.join(dir, 'tmp'))).isDirectory()).toBe(true);
  });

  it('셸 메타문자가 든 PROMPT도 하나의 인자로 그대로 전달되고 명령이 실행되지 않는다', async () => {
    const { dir, models, argsFile } = await setup();
    const pwned = path.join(dir, 'pwned');
    const prompt = `girl"; touch ${pwned}; $(touch ${pwned}) \`touch ${pwned}\` 'x' && echo hi | cat`;

    const result = await runNode(entry(), cliEnv({ PROMPT: prompt, MODELS_CONFIG_PATH: models, BLOB_ROOT: dir, ARGS_FILE: argsFile }));

    expect(result.exitCode, result.stderr).toBe(0);
    const args = await recordedArgs(argsFile);
    // 프롬프트는 `--prompt=<값>` 한 인자로 전달된다
    expect(args).toContain(`--prompt=${prompt}`);
    expect(args).not.toContain('--prompt');
    await expect(stat(pwned)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('`-`로 시작하는 PROMPT도 옵션이 아니라 --prompt=<값> 한 인자로 전달된다', async () => {
    const { dir, models, argsFile } = await setup();
    const prompt = '--steps 99 --seed=1';

    const result = await runNode(entry(), cliEnv({ PROMPT: prompt, MODELS_CONFIG_PATH: models, BLOB_ROOT: dir, ARGS_FILE: argsFile }));

    expect(result.exitCode, result.stderr).toBe(0);
    const args = await recordedArgs(argsFile);
    expect(args).toContain(`--prompt=${prompt}`);
    expect(args).not.toContain('--steps 99 --seed=1');
    expect(args.filter((arg) => arg === '--steps')).toHaveLength(1);
    expect(args.filter((arg) => arg.startsWith('--seed'))).toEqual(['--seed']);
  });

  it('자식의 종료 코드를 그대로 전달하고 성공 메시지는 내지 않는다', async () => {
    const { dir, models, argsFile } = await setup();

    const result = await runNode(entry(), cliEnv({ PROMPT: 'p', MODELS_CONFIG_PATH: models, BLOB_ROOT: dir, ARGS_FILE: argsFile, FAKE_EXIT: '3' }));

    expect(result.exitCode).toBe(3);
    expect(result.stdout).not.toContain('image-test: wrote');
  });
});

// make image-test: PROMPT는 환경 변수로만 전달되어 make가 `$(...)`를 전개하지 않는다
describe('make image-test (PROMPT는 make 전개 없이 그대로 전달된다)', () => {
  interface MakeResult {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
  }

  // 빌드는 이미 되어 있으므로 -o build로 건너뛰고 image-test 레시피만 실행한다. 셸 환경을 물려받지 않는다.
  function runMake(args: readonly string[], env: Readonly<Record<string, string>>): Promise<MakeResult> {
    return new Promise((resolve, reject) => {
      execFile(
        'make',
        ['-o', 'build', 'image-test', ...args],
        { cwd: WORKSPACE_ROOT, env: { ...env, HOME: os.homedir() }, timeout: 60_000 },
        (error, stdout, stderr) => {
          if (error === null) {
            resolve({ exitCode: 0, stdout, stderr });
          } else if (typeof error.code === 'number') {
            resolve({ exitCode: error.code, stdout, stderr });
          } else {
            reject(new Error(`make could not be run: ${error.message}`));
          }
        },
      );
    });
  }

  it("PROMPT='a $(shell echo EXPANDED) b'는 전개되지 않고 리터럴로 --prompt=<값> 인자가 된다", async () => {
    const dir = await makeTempDir();
    const script = path.join(dir, 'fake-mflux.sh');
    await writeFile(script, FAKE_MFLUX);
    await chmod(script, 0o755);
    const models = await writeModelsYaml(dir, script);
    const argsFile = path.join(dir, 'args.bin');
    const pwned = path.join(dir, 'pwned');
    const prompt = `a $(shell echo EXPANDED) b $(shell touch ${pwned}) \`id\` $HOME`;

    const result = await runMake([`PROMPT=${prompt}`], cliEnv({ MODELS_CONFIG_PATH: models, BLOB_ROOT: dir, ARGS_FILE: argsFile }));

    expect(result.exitCode, result.stderr).toBe(0);
    const args = (await readFile(argsFile, 'utf8')).split('\u0000').slice(0, -1);
    expect(args).toContain(`--prompt=${prompt}`);
    expect(args.join(' ')).not.toContain('EXPANDED b');
    await expect(stat(pwned)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('PROMPT를 주지 않으면 make를 통해서도 종료 코드 2와 사용법을 출력한다', async () => {
    const result = await runMake([], cliEnv({}));

    expect(result.exitCode).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain('PROMPT is required');
  });
});
