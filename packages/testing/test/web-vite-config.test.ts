import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { resolveConfig } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// apps/web/vite.config.ts 회귀 테스트: 루트 .env에 NODE_ENV=development가 있어도 `vite build` 설정은 production이어야 한다.
// (Vite의 loadEnv/envDir가 .env의 NODE_ENV를 읽으면 process.env.VITE_USER_NODE_ENV가 설정되어 개발 빌드로 바뀐다)
// 실제 저장소 루트 .env는 절대 수정하지 않는다. 스크래치 워크스페이스에 설정 파일을 복사해 거기에 .env를 만든다.

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
const WEB_DIR = path.join(WORKSPACE_ROOT, 'apps', 'web');

// resolveConfig가 건드리는 process.env 키 (테스트 전후로 복원한다)
const TOUCHED_KEYS = ['NODE_ENV', 'VITE_USER_NODE_ENV', 'API_PORT', 'API_HOST', 'WEB_DEV_PORT', 'WEB_PREVIEW_PORT'] as const;

let savedEnv: Partial<Record<(typeof TOUCHED_KEYS)[number], string | undefined>>;
const scratchDirs: string[] = [];

beforeEach(() => {
  savedEnv = {};
  for (const key of TOUCHED_KEYS) {
    savedEnv[key] = process.env[key];
  }
  // 포트 변수는 .env 파일 값/기본값을 검증하기 위해 비워 둔다 (호스트 셸 값에 영향받지 않게)
  for (const key of ['API_PORT', 'API_HOST', 'WEB_DEV_PORT', 'WEB_PREVIEW_PORT'] as const) {
    Reflect.deleteProperty(process.env, key);
  }
  Reflect.deleteProperty(process.env, 'VITE_USER_NODE_ENV');
  // vitest는 NODE_ENV=test를 설정하지만, 셸에서 실행하는 `vite build`는 NODE_ENV가 비어 있다. 그 조건을 재현한다.
  Reflect.deleteProperty(process.env, 'NODE_ENV');
});

afterEach(() => {
  for (const key of TOUCHED_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      process.env[key] = value;
    }
  }
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

// 스크래치 워크스페이스: <tmp>/ws/.env + <tmp>/ws/apps/web/{vite.config.ts,vite.env.ts,node_modules(심볼릭 링크)}
function createScratchWorkspace(envFile: string | undefined): string {
  const base = mkdtempSync(path.join(tmpdir(), 'lcc-vite-config-'));
  scratchDirs.push(base);
  const scratchWeb = path.join(base, 'apps', 'web');
  mkdirSync(scratchWeb, { recursive: true });
  for (const name of ['vite.config.ts', 'vite.env.ts']) {
    cpSync(path.join(WEB_DIR, name), path.join(scratchWeb, name));
  }
  // vite, @vitejs/plugin-react 해석용 (읽기 전용으로만 쓴다)
  symlinkSync(path.join(WEB_DIR, 'node_modules'), path.join(scratchWeb, 'node_modules'), 'dir');
  if (envFile !== undefined) {
    writeFileSync(path.join(base, '.env'), envFile);
  }
  return scratchWeb;
}

// 경로의 마지막 두 요소 (macOS의 /var -> /private/var 같은 심볼릭 링크 차이를 무시하고 비교한다)
function lastTwo(dir: string | false): string[] {
  return typeof dir === 'string' ? dir.split(path.sep).slice(-2) : [];
}

async function resolveBuildConfig(configFile: string): Promise<Awaited<ReturnType<typeof resolveConfig>>> {
  return resolveConfig({ configFile, logLevel: 'silent' }, 'build', 'production', 'production');
}

describe('apps/web/vite.config.ts 빌드 모드 (resolveConfig)', () => {
  it('루트 .env에 NODE_ENV=development가 있어도 production 빌드 설정이 유지된다', async () => {
    const configFile = path.join(createScratchWorkspace('NODE_ENV=development\nWEB_DEV_PORT=5300\n'), 'vite.config.ts');

    const config = await resolveBuildConfig(configFile);

    expect(config.isProduction).toBe(true);
    expect(config.mode).toBe('production');
    expect(process.env['VITE_USER_NODE_ENV']).toBeUndefined();
  });

  it('스크래치 .env의 포트 값은 server 설정에 반영된다 (설정 파일이 .env를 실제로 읽는다)', async () => {
    const configFile = path.join(
      createScratchWorkspace('NODE_ENV=development\nWEB_DEV_PORT=5300\nWEB_PREVIEW_PORT=4300\nAPI_PORT=3300\n'),
      'vite.config.ts',
    );

    const config = await resolveBuildConfig(configFile);

    expect(config.server.port).toBe(5300);
    expect(config.preview.port).toBe(4300);
    expect(config.server.host).toBe('127.0.0.1');
    expect(config.preview.host).toBe('127.0.0.1');
    expect(config.server.strictPort).toBe(true);
    expect(config.preview.strictPort).toBe(true);
    const proxy = config.server.proxy?.['/api'];
    expect(proxy).toMatchObject({ target: 'http://127.0.0.1:3300', changeOrigin: false });
  });

  it('.env가 없으면 기본 포트/프록시로 동작한다', async () => {
    const configFile = path.join(createScratchWorkspace(undefined), 'vite.config.ts');

    const config = await resolveBuildConfig(configFile);

    expect(config.isProduction).toBe(true);
    expect(config.server.port).toBe(5173);
    expect(config.preview.port).toBe(4173);
    expect(config.server.proxy?.['/api']).toMatchObject({ target: 'http://127.0.0.1:3000', changeOrigin: false });
  });

  it('process 환경 변수가 .env 값보다 우선한다', async () => {
    process.env['WEB_DEV_PORT'] = '5400';
    const configFile = path.join(createScratchWorkspace('WEB_DEV_PORT=5300\n'), 'vite.config.ts');

    const config = await resolveBuildConfig(configFile);

    expect(config.server.port).toBe(5400);
  });

  it('.env의 잘못된 포트는 값 없이 변수 이름만 담은 오류로 실패한다', async () => {
    const configFile = path.join(createScratchWorkspace('WEB_DEV_PORT=example-bad-port-value\n'), 'vite.config.ts');

    await expect(resolveBuildConfig(configFile)).rejects.toThrow('WEB_DEV_PORT must be an integer port between 1 and 65535');
    await expect(resolveBuildConfig(configFile)).rejects.not.toThrow(/example-bad-port-value/);
  });

  it('Vite 루트는 apps/web이고 envDir도 apps/web이다 (워크스페이스 루트 .env를 Vite가 직접 읽지 않는다)', async () => {
    const scratchWeb = createScratchWorkspace('NODE_ENV=development\n');

    const config = await resolveBuildConfig(path.join(scratchWeb, 'vite.config.ts'));

    expect(lastTwo(config.root)).toEqual(['apps', 'web']);
    expect(lastTwo(config.envDir)).toEqual(['apps', 'web']);
  });

  it('플러그인에 @tailwindcss/vite 플러그인이 포함된다 (Tailwind v4 빌드 연동)', async () => {
    const config = await resolveBuildConfig(path.join(WEB_DIR, 'vite.config.ts'));

    const names = config.plugins.map((plugin) => plugin.name);
    expect(names.some((name) => name.startsWith('@tailwindcss/vite')), names.join(', ')).toBe(true);
  });

  // 실제 저장소 설정 파일 (저장소 루트 .env는 읽기만 하고 값은 출력/수정하지 않는다)
  it('실제 설정 파일도 production 빌드 설정을 유지하고 dist에 아무것도 쓰지 않는다', async () => {
    const distExisted = existsSync(path.join(WEB_DIR, 'dist'));

    const config = await resolveBuildConfig(path.join(WEB_DIR, 'vite.config.ts'));

    expect(config.isProduction).toBe(true);
    expect(process.env['VITE_USER_NODE_ENV']).toBeUndefined();
    expect(lastTwo(config.root)).toEqual(['apps', 'web']);
    expect(lastTwo(config.envDir)).toEqual(['apps', 'web']);
    expect(config.server.host).toBe('127.0.0.1');
    expect(config.preview.host).toBe('127.0.0.1');
    expect(existsSync(path.join(WEB_DIR, 'dist'))).toBe(distExisted);
  });
});
