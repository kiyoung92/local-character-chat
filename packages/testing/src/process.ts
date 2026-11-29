import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';

// 빌드 산출물(dist)을 별도 프로세스로 실행하는 스모크 테스트용 헬퍼

// 저장소 루트 (packages/testing/src 또는 dist에서 세 단계 위)
export const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

// 저장소 루트 기준 dist 진입점의 절대 경로. 빌드되지 않았으면 원인을 알려 주며 실패한다.
export function distEntry(relativePath: string): string {
  const entry = path.join(WORKSPACE_ROOT, relativePath);
  if (!existsSync(entry)) {
    throw new Error(`${relativePath} does not exist; run "pnpm build" (tsc -b) before the smoke tests`);
  }
  return entry;
}

// 아무도 쓰지 않는 로컬 TCP 포트 하나를 얻는다 (닫힌 포트를 만들 때도 쓴다)
export async function getFreePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : undefined;
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  if (port === undefined) {
    throw new Error('could not determine a free port');
  }
  return port;
}

// 개발자의 .env와 셸 환경이 테스트에 새어 들어오지 않도록 모든 서버 변수를 명시한다.
// (dist 진입점은 루트 .env를 읽고 process.env가 우선하므로, 여기서 값을 모두 덮어쓴다.)
export function serverEnv(overrides: Readonly<Record<string, string>>): Record<string, string> {
  return {
    PATH: process.env['PATH'] ?? '',
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    API_HOST: '127.0.0.1',
    API_PORT: '3999',
    KAFKA_BROKERS: '127.0.0.1:1',
    KAFKA_CLIENT_ID: 'lcc-test',
    OLLAMA_BASE_URL: 'http://127.0.0.1:1',
    RERANKER: 'noop',
    BLOB_ROOT: path.join(os.tmpdir(), 'lcc-test-blobs'),
    MODELS_CONFIG_PATH: path.join(WORKSPACE_ROOT, 'config', 'models.yaml'),
    TOPICS_CONFIG_PATH: path.join(WORKSPACE_ROOT, 'config', 'topics.yaml'),
    HEALTH_TIMEOUT_MS: '2000',
    ...overrides,
  };
}

export interface ExitInfo {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  // 프로세스가 시작된 뒤 종료까지 걸린 시간 (ms)
  readonly elapsedMs: number;
}

export interface RunResult extends ExitInfo {
  readonly stdout: string;
  readonly stderr: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// node 프로세스 하나를 실행하고 stdout/stderr를 줄 단위로 모은다
export class ManagedProcess {
  readonly stdoutLines: string[] = [];
  readonly stderrLines: string[] = [];

  private readonly child: ChildProcessWithoutNullStreams;
  private readonly startedAt = performance.now();
  private exitInfo: ExitInfo | undefined;
  private readonly exited: Promise<ExitInfo>;
  private stdoutRemainder = '';
  private stderrRemainder = '';

  private constructor(entry: string, args: readonly string[], env: Readonly<Record<string, string>>) {
    // env를 통째로 지정해 부모 프로세스의 환경 변수를 물려받지 않는다
    this.child = spawn(process.execPath, ['--enable-source-maps', entry, ...args], {
      env: { ...env },
      cwd: WORKSPACE_ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stdout.setEncoding('utf8');
    this.child.stderr.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.stdoutRemainder = ManagedProcess.collect(this.stdoutRemainder + chunk, this.stdoutLines);
    });
    this.child.stderr.on('data', (chunk: string) => {
      this.stderrRemainder = ManagedProcess.collect(this.stderrRemainder + chunk, this.stderrLines);
    });
    this.exited = new Promise<ExitInfo>((resolve) => {
      this.child.once('close', (exitCode, signal) => {
        // 마지막 줄바꿈 없는 출력도 보존한다
        if (this.stdoutRemainder !== '') {
          this.stdoutLines.push(this.stdoutRemainder);
          this.stdoutRemainder = '';
        }
        if (this.stderrRemainder !== '') {
          this.stderrLines.push(this.stderrRemainder);
          this.stderrRemainder = '';
        }
        const info: ExitInfo = { exitCode, signal, elapsedMs: performance.now() - this.startedAt };
        this.exitInfo = info;
        resolve(info);
      });
    });
  }

  static start(entry: string, env: Readonly<Record<string, string>>, args: readonly string[] = []): ManagedProcess {
    return new ManagedProcess(entry, args, env);
  }

  // 완성된 줄을 target에 넣고 남은 조각을 돌려준다
  private static collect(text: string, target: string[]): string {
    const parts = text.split('\n');
    const remainder = parts.pop() ?? '';
    for (const line of parts) {
      if (line !== '') {
        target.push(line);
      }
    }
    return remainder;
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  get hasExited(): boolean {
    return this.exitInfo !== undefined;
  }

  // 진단용: stdout과 stderr 전체 (비밀 값은 호출자가 넣지 않는다)
  get output(): string {
    return [...this.stdoutLines, ...this.stderrLines].join('\n');
  }

  // stdout/stderr에서 조건을 만족하는 줄이 나올 때까지 기다린다. 프로세스가 먼저 끝나면 실패한다.
  async waitForLine(predicate: (line: string) => boolean, timeoutMs: number): Promise<string> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const found = [...this.stdoutLines, ...this.stderrLines].find(predicate);
      if (found !== undefined) {
        return found;
      }
      if (this.exitInfo !== undefined) {
        throw new Error(`process exited (code ${String(this.exitInfo.exitCode)}) before the expected line appeared:\n${this.output}`);
      }
      if (performance.now() > deadline) {
        throw new Error(`timed out after ${String(timeoutMs)}ms waiting for a log line:\n${this.output}`);
      }
      await sleep(25);
    }
  }

  kill(signal: NodeJS.Signals): void {
    this.child.kill(signal);
  }

  async waitForExit(timeoutMs: number): Promise<ExitInfo> {
    const timeout = sleep(timeoutMs).then(() => 'timeout' as const);
    const result = await Promise.race([this.exited, timeout]);
    if (result === 'timeout') {
      this.child.kill('SIGKILL');
      await this.exited;
      throw new Error(`process did not exit within ${String(timeoutMs)}ms:\n${this.output}`);
    }
    return result;
  }

  // 테스트 정리용: 아직 살아 있으면 강제 종료한다
  async dispose(): Promise<void> {
    if (this.exitInfo === undefined) {
      this.child.kill('SIGKILL');
      await this.exited;
    }
  }
}

// 끝까지 실행하고 종료 코드와 출력을 돌려준다 (종료하지 않으면 SIGKILL 후 실패)
export async function runNode(
  entry: string,
  env: Readonly<Record<string, string>>,
  options: { readonly timeoutMs?: number; readonly args?: readonly string[] } = {},
): Promise<RunResult> {
  const managed = ManagedProcess.start(entry, env, options.args ?? []);
  const info = await managed.waitForExit(options.timeoutMs ?? 30_000);
  return { ...info, stdout: managed.stdoutLines.join('\n'), stderr: managed.stderrLines.join('\n') };
}

// JSON 로그 한 줄을 객체로 해석한다 (JSON이 아니면 undefined)
export function parseJsonLine(line: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed)) : undefined;
  } catch {
    return undefined;
  }
}

// pino JSON 로그에서 msg가 일치하는 줄인지 확인한다
export function hasLogMessage(line: string, message: string): boolean {
  return parseJsonLine(line)?.['msg'] === message;
}
