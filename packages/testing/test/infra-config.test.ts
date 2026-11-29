import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// 인프라/설정 파일의 정적 검사: docker-compose.yml(kafka-ui 프로필), .gitignore(/data/), Makefile 타깃.
// 실제로 컨테이너를 띄우지 않고 파일 내용과 `make -n`(실행하지 않고 레시피만 출력)로 확인한다.

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function readRootFile(name: string): string {
  return readFileSync(path.join(WORKSPACE_ROOT, name), 'utf8');
}

// .env.example의 활성(주석 아님) KEY=VALUE 목록
function parseEnvExample(): ReadonlyMap<string, string> {
  const entries: [string, string][] = [];
  for (const line of readRootFile('.env.example').split('\n')) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match !== null) {
      entries.push([match[1] ?? '', match[2] ?? '']);
    }
  }
  return new Map(entries);
}

// `make -n <args>`: 레시피를 실행하지 않고 출력만 얻는다
function makeDryRun(...args: string[]): string {
  return execFileSync('make', ['-n', ...args], { cwd: WORKSPACE_ROOT, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '' } });
}

// docker-compose.yml의 최상위 services 아래 서비스별 텍스트 블록 (들여쓰기 2칸 키 기준)
function composeServiceBlocks(): ReadonlyMap<string, string> {
  const lines = readRootFile('docker-compose.yml').split('\n');
  const start = lines.findIndex((line) => line === 'services:');
  const blocks = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) {
      break;
    }
    const header = /^ {2}([a-z][a-z0-9-]*):\s*$/.exec(line);
    if (header?.[1] !== undefined) {
      current = [];
      blocks.set(header[1], current);
    } else if (!line.trim().startsWith('#')) {
      // 주석 줄은 제외한다 (설정 이름이 주석에 언급돼도 값으로 보지 않는다)
      current?.push(line);
    }
  }
  return new Map([...blocks].map(([name, body]) => [name, body.join('\n')]));
}

describe('docker-compose.yml', () => {
  const blocks = composeServiceBlocks();

  it('서비스는 postgres, kafka, kafka-ui 세 개다', () => {
    expect([...blocks.keys()].sort()).toEqual(['kafka', 'kafka-ui', 'postgres']);
  });

  it('kafka-ui는 tools 프로필에만 속한다 (기본 기동 대상이 아니다)', () => {
    expect(blocks.get('kafka-ui')).toMatch(/^ {4}profiles:\s*\["tools"\]\s*$/m);
  });

  it('postgres와 kafka에는 프로필이 없어 기본으로 기동된다', () => {
    expect(blocks.get('postgres')).not.toMatch(/^ {4}profiles:/m);
    expect(blocks.get('kafka')).not.toMatch(/^ {4}profiles:/m);
  });

  // 호스트 포트 매핑 문자열 목록 ("..." 형식 한 줄)
  function portMappings(block: string): string[] {
    return [...block.matchAll(/^\s+- "([^"]*:\d+)"\s*$/gm)].map((match) => match[1] ?? '');
  }

  it('모든 호스트 포트는 리터럴 127.0.0.1에만 바인딩한다 (바인드 주소는 환경 변수로 바꿀 수 없다)', () => {
    for (const [name, block] of blocks) {
      const ports = portMappings(block);
      expect(ports.length, name).toBeGreaterThan(0);
      for (const port of ports) {
        // 바인드 주소는 리터럴이고, 호스트 포트 번호만 `${*_HOST_PORT:-기본값}`이다
        expect(port, name).toMatch(/^127\.0\.0\.1:\$\{[A-Z_]+_HOST_PORT:-\d+\}:\d+$/);
      }
    }
  });

  it('호스트 포트는 서비스별 환경 변수와 기본값(15432 / 19092 / 18080)으로 매핑된다', () => {
    expect(portMappings(blocks.get('postgres') ?? '')).toEqual(['127.0.0.1:${POSTGRES_HOST_PORT:-15432}:5432']);
    expect(portMappings(blocks.get('kafka') ?? '')).toEqual(['127.0.0.1:${KAFKA_HOST_PORT:-19092}:19092']);
    expect(portMappings(blocks.get('kafka-ui') ?? '')).toEqual(['127.0.0.1:${KAFKA_UI_HOST_PORT:-18080}:8080']);
  });

  it('kafka의 호스트용 광고 리스너는 포트 매핑과 같은 KAFKA_HOST_PORT(기본 19092)를 쓰고 주소는 127.0.0.1이다', () => {
    const block = blocks.get('kafka') ?? '';
    const advertised = /^ {6}KAFKA_ADVERTISED_LISTENERS:\s*(\S+)\s*$/m.exec(block)?.[1] ?? '';
    expect(advertised).toBe('PLAINTEXT://kafka:9092,PLAINTEXT_HOST://127.0.0.1:${KAFKA_HOST_PORT:-19092}');
    // 컨테이너 안 리스너 포트는 고정이다 (호스트 포트만 바뀐다)
    expect(block).toMatch(/KAFKA_LISTENERS:.*PLAINTEXT_HOST:\/\/:19092/);
    // 광고 주소와 포트 매핑이 같은 변수/기본값을 쓴다
    const mappingVar = /\$\{(KAFKA_HOST_PORT:-\d+)\}/.exec(portMappings(block)[0] ?? '')?.[1] ?? '';
    expect(mappingVar).not.toBe('');
    expect(advertised).toContain(`\${${mappingVar}}`);
  });

  it('compose가 참조하는 모든 ${VAR}는 .env.example에 문서화되어 있다', () => {
    const compose = [...blocks.values()].join('\n');
    // `$${VAR}`(컨테이너 안 셸로 넘기는 이스케이프)는 compose 변수가 아니므로 제외한다
    const referenced = new Set([...compose.matchAll(/(?<!\$)\$\{([A-Za-z_][A-Za-z0-9_]*)/g)].map((match) => match[1] ?? ''));
    expect([...referenced].sort()).toEqual(
      ['KAFKA_HOST_PORT', 'KAFKA_UI_HOST_PORT', 'POSTGRES_DB', 'POSTGRES_HOST_PORT', 'POSTGRES_PASSWORD', 'POSTGRES_USER'],
    );
    const documented = parseEnvExample();
    for (const name of referenced) {
      expect(documented.has(name), name).toBe(true);
    }
  });

  it('kafka-ui는 UI에서 클러스터 설정을 바꾸지 못하게 DYNAMIC_CONFIG_ENABLED를 켜지 않는다', () => {
    expect(blocks.get('kafka-ui')).not.toContain('DYNAMIC_CONFIG_ENABLED');
  });

  it('kafka-ui는 읽기 전용 모드(KAFKA_CLUSTERS_0_READONLY: "true")로 뜬다', () => {
    expect(blocks.get('kafka-ui')).toMatch(/^ {6}KAFKA_CLUSTERS_0_READONLY:\s*"true"\s*$/m);
  });

  it('kafka-ui는 Docker 재시작 후 저절로 다시 뜨지 않도록 restart: "no"이다', () => {
    const block = blocks.get('kafka-ui') ?? '';
    expect(block).toMatch(/^ {4}restart:\s*"no"\s*$/m);
    expect(block).not.toMatch(/^ {4}restart:\s*(?!"no")\S/m);
    expect(block).not.toContain('unless-stopped');
    expect(block).not.toMatch(/restart:\s*(always|on-failure)/);
  });

  it('postgres와 kafka의 재시작 정책은 유지된다 (unless-stopped)', () => {
    expect(blocks.get('postgres')).toMatch(/^ {4}restart:\s*unless-stopped\s*$/m);
    expect(blocks.get('kafka')).toMatch(/^ {4}restart:\s*unless-stopped\s*$/m);
  });

  it('kafka-ui는 kafka가 healthy가 된 뒤에 시작한다', () => {
    expect(blocks.get('kafka-ui')).toMatch(/depends_on:\s*\n\s+kafka:\s*\n\s+condition: service_healthy/);
  });
});

// apps/web/vite.config.ts: /api 프록시는 브라우저의 원래 Host를 그대로 api에 넘겨야 api의 Host 허용 목록(DNS rebinding 방어)이 유효하다.
describe('apps/web/vite.config.ts', () => {
  // 주석 줄은 제외한다 (주석이 금지 설정을 언급해도 값으로 보지 않는다)
  const source = readRootFile('apps/web/vite.config.ts')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');

  it('/api 프록시는 target을 환경 변수에서 해석한 값으로 쓰고 changeOrigin: false를 명시한다', () => {
    const proxy = /'\/api':\s*\{([^}]*)\}/.exec(source)?.[1] ?? '';
    expect(proxy).toMatch(/target:\s*apiProxyTarget\b/);
    expect(proxy).toMatch(/changeOrigin:\s*false\b/);
    // 하드코딩된 target이 남아 있지 않다
    expect(source).not.toMatch(/target:\s*'http/);
  });

  it('포트와 프록시 대상은 루트 .env 하나를 loadWorkspaceEnv로 읽어 resolveWebServerEnv로 얻는다', () => {
    expect(source).toMatch(/from '\.\/vite\.env\.ts'/);
    expect(source).toMatch(/loadWorkspaceEnv\(path\.join\(workspaceRoot,\s*'\.env'\),\s*process\.env,/);
    expect(source).toMatch(/resolveWebServerEnv\(env\)/);
    expect(source).toMatch(/port:\s*devPort\b/);
    expect(source).toMatch(/port:\s*previewPort\b/);
  });

  it('Vite의 loadEnv/envDir를 쓰지 않고 root를 apps/web으로 고정한다 (.env의 NODE_ENV가 빌드 모드를 바꾸지 않게)', () => {
    expect(source).not.toMatch(/loadEnv/);
    expect(source).not.toMatch(/envDir/);
    expect(source).toMatch(/^\s*root:\s*webRoot,/m);
    expect(source).toMatch(/const webRoot = fileURLToPath\(new URL\('\.',\s*import\.meta\.url\)\)/);
  });

  it('envPrefix를 바꾸지 않는다 (.env 변수가 클라이언트 번들에 노출되지 않는다)', () => {
    expect(source).not.toMatch(/envPrefix/);
    expect(source).not.toMatch(/\bdefine\s*:/);
  });

  it('changeOrigin을 true로 켜는 곳이 없다', () => {
    expect(source).not.toMatch(/changeOrigin:\s*true/);
    expect(source).not.toMatch(/changeOrigin:\s*(?!false\b)\S/);
  });

  it('server.allowedHosts를 true(모든 Host 허용)로 설정하지 않는다', () => {
    expect(source).not.toMatch(/allowedHosts:\s*true/);
    expect(source).not.toMatch(/allowedHosts:\s*(?!\[)/);
  });

  it('개발/preview 서버 모두 호스트를 리터럴 127.0.0.1로 고정하고 strictPort를 쓴다', () => {
    expect(source).toMatch(/server:\s*\{\s*host:\s*'127\.0\.0\.1',\s*port:\s*devPort,\s*strictPort:\s*true/);
    expect(source).toMatch(/preview:\s*\{\s*host:\s*'127\.0\.0\.1',\s*port:\s*previewPort,\s*strictPort:\s*true/);
    // 호스트는 환경 변수/변수에서 오지 않고, 와일드카드도 아니다
    expect([...source.matchAll(/\bhost:\s*(\S+),/g)].map((match) => match[1])).toEqual(["'127.0.0.1'", "'127.0.0.1'"]);
  });
});

describe('.env.example', () => {
  const env = parseEnvExample();

  it('compose/vite가 읽는 포트 변수를 모두 정의한다 (1~65535 정수)', () => {
    for (const name of ['POSTGRES_HOST_PORT', 'KAFKA_HOST_PORT', 'KAFKA_UI_HOST_PORT', 'WEB_PREVIEW_PORT', 'WEB_DEV_PORT', 'API_PORT']) {
      expect(env.get(name), name).toMatch(/^[1-9]\d{0,4}$/);
      expect(Number(env.get(name)), name).toBeLessThanOrEqual(65535);
    }
  });

  it('호스트 포트 기본값이 compose의 기본값과 같다', () => {
    const compose = readRootFile('docker-compose.yml');
    const composeDefault = (name: string): string | undefined => new RegExp(`\\$\\{${name}:-(\\d+)\\}`).exec(compose)?.[1];
    expect(composeDefault('POSTGRES_HOST_PORT')).toBeDefined();
    expect(env.get('POSTGRES_HOST_PORT')).toBe(composeDefault('POSTGRES_HOST_PORT'));
    expect(env.get('KAFKA_HOST_PORT')).toBe(composeDefault('KAFKA_HOST_PORT'));
    expect(env.get('KAFKA_UI_HOST_PORT')).toBe(composeDefault('KAFKA_UI_HOST_PORT'));
  });

  it('DATABASE_URL의 포트는 POSTGRES_HOST_PORT이고 사용자/비밀번호/DB는 POSTGRES_*와 일치한다', () => {
    const url = new URL(env.get('DATABASE_URL') ?? '');
    expect(url.protocol).toBe('postgres:');
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).toBe(env.get('POSTGRES_HOST_PORT'));
    expect(url.username).toBe(env.get('POSTGRES_USER'));
    expect(url.password).toBe(env.get('POSTGRES_PASSWORD'));
    expect(url.pathname).toBe(`/${env.get('POSTGRES_DB') ?? ''}`);
  });

  it('KAFKA_BROKERS의 포트는 KAFKA_HOST_PORT이고 주소는 127.0.0.1이다', () => {
    expect(env.get('KAFKA_BROKERS')).toBe(`127.0.0.1:${env.get('KAFKA_HOST_PORT') ?? ''}`);
  });

  it('API_HOST/API_PORT/WEB_DEV_PORT/KAFKA_BROKERS 값이 adapters 설정(env.ts)의 기본값과 같다', () => {
    const schema = readRootFile('packages/adapters/src/config/env.ts');
    const fromSchema = (pattern: RegExp): string | undefined => pattern.exec(schema)?.[1];
    expect(env.get('API_HOST')).toBe(fromSchema(/API_HOST:[^\n]*\.default\('([^']+)'\)/));
    expect(env.get('API_PORT')).toBe(fromSchema(/API_PORT:\s*portNumber\.default\((\d+)\)/));
    expect(env.get('WEB_DEV_PORT')).toBe(fromSchema(/WEB_DEV_PORT:\s*portNumber\.default\((\d+)\)/));
    expect(env.get('KAFKA_BROKERS')).toBe(fromSchema(/KAFKA_BROKERS:\s*brokerList\.default\(\['([^']+)'\]\)/));
  });

  it('API_PORT/WEB_DEV_PORT/WEB_PREVIEW_PORT 값이 vite.env.ts의 기본값과 같다', () => {
    const helper = readRootFile('apps/web/vite.env.ts');
    const constant = (name: string): string | undefined => new RegExp(`const ${name} = (\\d+);`).exec(helper)?.[1];
    expect(env.get('API_PORT')).toBe(constant('DEFAULT_API_PORT'));
    expect(env.get('WEB_DEV_PORT')).toBe(constant('DEFAULT_WEB_DEV_PORT'));
    expect(env.get('WEB_PREVIEW_PORT')).toBe(constant('DEFAULT_WEB_PREVIEW_PORT'));
  });

  it('실제 비밀 값처럼 보이는 토큰/키를 담고 있지 않다 (공개 저장소)', () => {
    const text = readRootFile('.env.example');
    const secretPatterns: readonly RegExp[] = [
      /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      /\bAKIA[0-9A-Z]{16}\b/,
      /\bgh[pousr]_[A-Za-z0-9]{20,}/,
      /\bgithub_pat_[A-Za-z0-9_]{20,}/,
      /\bsk-[A-Za-z0-9_-]{20,}/,
      /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
      /\bAIza[0-9A-Za-z_-]{30,}/,
    ];
    for (const pattern of secretPatterns) {
      expect(text, String(pattern)).not.toMatch(pattern);
    }
    // 긴 무작위 문자열(32자 이상) 값이 없다
    for (const [name, value] of env) {
      expect(value, name).not.toMatch(/^[A-Za-z0-9+/_=-]{32,}$/);
    }
  });

  it('자격 증명 계열 값은 누가 봐도 예시 값이다 ("example" 포함)', () => {
    const credentialKeys = [...env.keys()].filter((name) => /(PASSWORD|SECRET|TOKEN|KEY)/.test(name));
    expect(credentialKeys).toContain('POSTGRES_PASSWORD');
    for (const name of credentialKeys) {
      expect(env.get(name), name).toMatch(/example/i);
    }
    expect(env.get('POSTGRES_USER')).toMatch(/example/i);
  });

  it('DATABASE_URL의 사용자/비밀번호도 예시 값이며 POSTGRES_USER/POSTGRES_PASSWORD와 같다', () => {
    const url = new URL(env.get('DATABASE_URL') ?? '');
    expect(url.username).toMatch(/example/i);
    expect(url.password).toMatch(/example/i);
    expect(url.username).toBe(env.get('POSTGRES_USER'));
    expect(url.password).toBe(env.get('POSTGRES_PASSWORD'));
  });
});

describe('.gitignore', () => {
  const lines = readRootFile('.gitignore')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

  it('로컬 데이터는 저장소 루트의 /data/만 무시한다 (하위 패키지의 data/ 디렉터리는 무시하지 않는다)', () => {
    expect(lines).toContain('/data/');
    expect(lines).not.toContain('data/');
    expect(lines).not.toContain('data');
    expect(lines).not.toContain('**/data/');
  });

  it('.env는 무시하고 .env.example은 추적한다', () => {
    expect(lines).toContain('.env');
    expect(lines).toContain('!.env.example');
  });

  it('.env 변형, 키/인증서, 개인 설정, IDE 설정 패턴을 포함한다', () => {
    for (const pattern of ['.env', '.env.*', '!.env.example', '.envrc', '*.pem', '*.key', '*.p12', '*.pfx', '.claude/settings.local.json', '.idea/', '.vscode/']) {
      expect(lines, pattern).toContain(pattern);
    }
  });

  it('!.env.example은 .env.* 뒤에 와서 예외가 유효하다', () => {
    expect(lines.indexOf('!.env.example')).toBeGreaterThan(lines.indexOf('.env.*'));
  });

  // 실제 git 규칙으로 확인한다 (git check-ignore: 무시되면 0, 아니면 1)
  function isIgnored(file: string): boolean {
    try {
      execFileSync('git', ['check-ignore', '-q', '--no-index', file], { cwd: WORKSPACE_ROOT, stdio: 'ignore' });
      return true;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'status' in error && error.status === 1) {
        return false;
      }
      throw error;
    }
  }

  it('git check-ignore: 비밀/개인 파일은 무시한다', () => {
    for (const file of ['.env', '.env.local', '.env.production', '.envrc', 'foo.pem', 'sub/dir/server.key', 'cert.p12', 'cert.pfx', '.env.development', 'apps/web/.env.local', '.claude/settings.local.json', '.idea/workspace.xml', '.vscode/settings.json', '.cache/x', 'tools/image-gen/.cache/x', 'models--org--name/blob', 'cache/huggingface/hub/x']) {
      expect(isIgnored(file), file).toBe(true);
    }
  });

  it('git check-ignore: .env.example과 공유 설정은 무시하지 않는다', () => {
    for (const file of ['.env.example', '.claude/settings.json', 'apps/web/vite.env.ts', 'docker-compose.yml']) {
      expect(isIgnored(file), file).toBe(false);
    }
  });

  // *.local 패턴은 제거되었고 캐시 패턴은 실제 캐시 레이아웃만 대상으로 한다 (소스를 가리면 안 된다)
  it('*.local과 광범위한 캐시 패턴은 쓰지 않는다', () => {
    expect(lines).not.toContain('*.local');
    expect(lines).not.toContain('.cache/');
    expect(lines).not.toContain('huggingface/');
    expect(lines).toEqual(expect.arrayContaining(['/.cache/', '/tools/image-gen/.cache/', '**/huggingface/hub/', 'models--*/']));
  });

  it('git check-ignore: 이름이 비슷한 소스 파일은 무시하지 않는다', () => {
    for (const file of ['packages/adapters/src/huggingface/index.ts', 'apps/web/src/.cache/x.ts', 'vite.config.local.ts', 'apps/web/vite.config.local.ts']) {
      expect(isIgnored(file), file).toBe(false);
    }
  });
});

describe('Makefile (make -n)', () => {
  it('db-drift 타깃이 있고 drizzle-kit check와 generate를 임시 사본에서 실행한다', () => {
    const output = makeDryRun('db-drift');

    expect(output).toContain('pnpm build');
    expect(output).toContain('drizzle-kit check --dialect=postgresql');
    expect(output).toContain('drizzle-kit generate --dialect=postgresql --schema=./dist/schema/index.js');
    expect(output).toContain('mktemp -d');
    expect(output).toContain('schema drift detected');
  });

  it('db-drift의 drizzle-kit generate는 stdin을 /dev/null로 막는다 (대화형 질문에서 멈추지 않는다)', () => {
    const output = makeDryRun('db-drift');
    const generate = output.split('\n').find((line) => line.includes('drizzle-kit generate')) ?? '';

    expect(generate).toMatch(/drizzle-kit generate .*<\/dev\/null/);
    // 로그 리다이렉트와 실패 시 로그 출력은 유지된다
    expect(generate).toContain('generate.log');
    expect(generate).toContain('exit 1');
  });

  it('db-drift의 drizzle-kit check에는 stdin 리다이렉트가 없다 (generate만 대화형 질문을 한다)', () => {
    const checkLine = makeDryRun('db-drift').split('\n').find((line) => line.includes('drizzle-kit check')) ?? '';
    expect(checkLine).not.toContain('</dev/null');
  });

  it('kafka-ui 타깃은 tools 프로필로 kafka-ui만 기동한다', () => {
    expect(makeDryRun('kafka-ui')).toContain('docker compose --profile tools up -d --wait kafka-ui');
  });

  it('up은 프로필 없이 기본 서비스만 기동한다 (kafka-ui 제외)', () => {
    const output = makeDryRun('up');
    expect(output).toContain('docker compose up -d --wait');
    expect(output).not.toContain('--profile');
    expect(output).not.toContain('kafka-ui');
  });

  it('down은 tools 프로필까지 포함해 중지하고 볼륨은 지우지 않는다', () => {
    const output = makeDryRun('down');
    expect(output).toContain('docker compose --profile tools down');
    expect(output).not.toMatch(/(^|\s)(-v|--volumes)(\s|$)/);
  });

  it('check-prereqs는 ollama 실행 파일 확인 뒤 ollama list로 서버 실행 여부까지 확인한다', () => {
    const output = makeDryRun('check-prereqs');
    expect(output).toContain('command -v ollama');
    expect(output).toContain('ollama list');
    expect(output.indexOf('command -v ollama')).toBeLessThan(output.indexOf('ollama list'));
  });

  it('help가 새 타깃(db-drift, kafka-ui)을 설명과 함께 나열한다', () => {
    const output = execFileSync('make', ['help'], { cwd: WORKSPACE_ROOT, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '' } });
    expect(output).toMatch(/db-drift\s.*drift/);
    expect(output).toMatch(/kafka-ui\s.*kafka-ui/);
  });

  it('.PHONY 목록에 db-drift와 kafka-ui가 있다', () => {
    const phony = /^\.PHONY:(.*)$/m.exec(readRootFile('Makefile'))?.[1] ?? '';
    const targets = phony.trim().split(/\s+/);
    expect(targets).toContain('db-drift');
    expect(targets).toContain('kafka-ui');
  });

  it('test는 typecheck -> lint -> pnpm test 순서다', () => {
    const output = makeDryRun('test');
    const typecheck = output.indexOf('pnpm typecheck');
    const lint = output.indexOf('pnpm lint');
    const test = output.lastIndexOf('pnpm test');
    expect(typecheck).toBeGreaterThanOrEqual(0);
    expect(lint).toBeGreaterThan(typecheck);
    expect(test).toBeGreaterThan(lint);
  });

  it('image-test의 PROMPT는 레시피 문자열에 보간되지 않고 환경 변수로만 전달된다', () => {
    const output = makeDryRun('image-test', 'PROMPT=hello');
    expect(output).toContain('pnpm --filter @lcc/worker run image-test');
    expect(output).not.toContain('hello');
    expect(readRootFile('Makefile')).toMatch(/^export PROMPT$/m);
  });
});
