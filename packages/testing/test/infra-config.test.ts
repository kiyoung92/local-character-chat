import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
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

// 자격 증명성 변수 이름인지 판별한다: `_`로 나눈 세그먼트 중에 PASSWORD, SECRET, TOKEN, KEY(복수형 S 허용)가 있으면 자격 증명이다.
// 부분 문자열이 아니라 세그먼트로 보므로 TOKENIZER_CACHE_DIR(토크나이저 경로)는 해당하지 않고,
// HF_TOKEN, POSTGRES_PASSWORD, API_KEY(S), AUTH_TOKENS, CLIENT_SECRETS, TOKEN_VALUE 등은 계속 잡힌다.
const CREDENTIAL_SEGMENT = /^(?:PASSWORD|SECRET|TOKEN|KEY)S?$/;

function isCredentialName(name: string): boolean {
  return name.split('_').some((segment) => CREDENTIAL_SEGMENT.test(segment));
}

// .env.example의 주석 처리된 `# KEY=VALUE` 문서 줄 목록 (설명 문장은 제외하고 대문자 변수 이름 형식만)
function parseCommentedEnvExample(): ReadonlyMap<string, string> {
  const entries: [string, string][] = [];
  for (const line of readRootFile('.env.example').split('\n')) {
    const match = /^#\s*([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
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
      /\bhf_[A-Za-z0-9]{30,}/,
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
    const credentialKeys = [...env.keys()].filter(isCredentialName);
    expect(credentialKeys).toContain('POSTGRES_PASSWORD');
    for (const name of credentialKeys) {
      expect(env.get(name), name).toMatch(/example/i);
    }
    expect(env.get('POSTGRES_USER')).toMatch(/example/i);
  });

  it('주석으로 문서화한 자격 증명 변수(HF_TOKEN 등)의 예시 값도 "example"을 포함한다', () => {
    const commented = parseCommentedEnvExample();
    expect(commented.has('HF_TOKEN')).toBe(true);
    for (const [name, value] of commented) {
      if (isCredentialName(name)) {
        expect(value, name).toMatch(/example/i);
      }
    }
  });

  describe('자격 증명 이름 판별은 _ 세그먼트 기준이다 (TOKENIZER_CACHE_DIR 오탐 방지, 기존 탐지 유지)', () => {
    it.each(['HF_TOKEN', 'API_KEY', 'POSTGRES_PASSWORD', 'CLIENT_SECRET', 'TOKEN', 'KEY', 'SECRET_VALUE', 'ACCESS_TOKEN_VALUE', 'SOME_API_KEY_ID', 'DB_PASSWORD', 'API_KEYS', 'AUTH_TOKENS', 'CLIENT_SECRETS', 'DB_PASSWORDS', 'KEYS_FILE'])(
      '%s는 자격 증명으로 판별한다',
      (name) => {
        expect(isCredentialName(name)).toBe(true);
      },
    );

    it.each(['TOKENIZER_CACHE_DIR', 'KEYBOARD_LAYOUT', 'MONKEY_PATH', 'SECRETARY_NAME', 'TOKENIZERS_DIR', 'MONKEYS_PATH', 'API_PORT', 'DATABASE_URL', 'BLOB_ROOT'])('%s는 자격 증명이 아니다', (name) => {
      expect(isCredentialName(name)).toBe(false);
    });

    it('.env.example의 TOKENIZER_CACHE_DIR은 자격 증명 목록에 들어가지 않고 HF_TOKEN 이름은 판별된다', () => {
      expect([...env.keys()].filter(isCredentialName)).not.toContain('TOKENIZER_CACHE_DIR');
      expect(isCredentialName('HF_TOKEN')).toBe(true);
    });
  });

  it('TOKENIZER_CACHE_DIR은 활성 항목이고 기본값이 adapters 설정(env.ts)의 기본값과 같다', () => {
    const schema = readRootFile('packages/adapters/src/config/env.ts');
    const defaultFromSchema = /DEFAULT_TOKENIZER_CACHE_DIR = '([^']+)'/.exec(schema)?.[1];

    expect(defaultFromSchema).toBe('./.cache/tokenizers');
    expect(env.get('TOKENIZER_CACHE_DIR')).toBe(defaultFromSchema);
    // 서버 환경 스키마와 make tokenizers CLI 스키마가 같은 상수를 쓴다
    expect([...schema.matchAll(/TOKENIZER_CACHE_DIR: filePath\.default\(DEFAULT_TOKENIZER_CACHE_DIR\)/g)]).toHaveLength(2);
  });

  it('채팅 생성 타임아웃·하트비트 3개는 활성 항목이고 값과 범위가 adapters 설정(env.ts)과 같다 (I6)', () => {
    const schema = readRootFile('packages/adapters/src/config/env.ts');
    const rows: readonly (readonly [string, string, string, string])[] = [
      ['GENERATION_START_TIMEOUT_MS', '1000', '300_000', '120_000'],
      ['GENERATION_IDLE_TIMEOUT_MS', '1000', '300_000', '60_000'],
      ['SSE_HEARTBEAT_INTERVAL_MS', '1000', '60_000', '15_000'],
    ];
    for (const [name, min, max, defaultValue] of rows) {
      expect(schema, name).toContain(`${name}: millisecondsInRange(${min}, ${max}).default(${defaultValue})`);
      expect(env.get(name), name).toBe(defaultValue.replaceAll('_', ''));
      // 범위가 .env.example 주석에 적혀 있다
      const documented = readRootFile('.env.example');
      expect(documented, name).toContain(`(${min}~${max.replaceAll('_', '')})`);
    }
  });

  it('채팅 생성 변수 이름은 자격 증명으로 오탐되지 않는다 (공개 저장소 안전 검사 유지)', () => {
    for (const name of ['GENERATION_START_TIMEOUT_MS', 'GENERATION_IDLE_TIMEOUT_MS', 'SSE_HEARTBEAT_INTERVAL_MS']) {
      expect(isCredentialName(name), name).toBe(false);
    }
  });

  it('TOKENIZER_CACHE_DIR 기본 경로는 gitignore된 .cache/ 아래다', () => {
    expect(env.get('TOKENIZER_CACHE_DIR')?.startsWith('./.cache/')).toBe(true);
  });

  it('HF_TOKEN과 SKIP_TOKENIZERS는 주석 문서 줄로만 있고 활성 값으로 들어 있지 않다 (실제 토큰을 파일에 두지 않는다)', () => {
    expect(env.has('HF_TOKEN')).toBe(false);
    expect(env.has('SKIP_TOKENIZERS')).toBe(false);
    const commented = parseCommentedEnvExample();
    expect(commented.get('HF_TOKEN')).toBe('example-hf-token');
    expect(commented.has('SKIP_TOKENIZERS')).toBe(true);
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
    for (const file of ['.env', '.env.local', '.env.production', '.envrc', 'foo.pem', 'sub/dir/server.key', 'cert.p12', 'cert.pfx', '.env.development', 'apps/web/.env.local', '.claude/settings.local.json', '.idea/workspace.xml', '.vscode/settings.json', '.npmrc', 'apps/web/.npmrc', '.yarnrc.yml', 'id_rsa', 'id_rsa.pub', 'keys/id_ed25519', 'keys/id_ed25519.pub', 'id_ecdsa', '.cache/x', 'tools/image-gen/.cache/x', 'models--org--name/blob', 'cache/huggingface/hub/x']) {
      expect(isIgnored(file), file).toBe(true);
    }
  });

  it('git check-ignore: 토크나이저 캐시(.cache/tokenizers)는 무시하고 합성 테스트 픽스처는 무시하지 않는다 (T7)', () => {
    const revision = 'b968826d9c46dd6066d109eabc6255188de91218';
    for (const file of ['.cache/tokenizers/Qwen__Qwen3-8B/' + revision + '/tokenizer.json', '.cache/tokenizers/Qwen__Qwen3-8B/' + revision + '/tokenizer_config.json', '.cache/tokenizers/x']) {
      expect(isIgnored(file), file).toBe(true);
    }
    const fixture = 'packages/adapters/test/fixtures/tokenizers/example__tiny/0123456789abcdef0123456789abcdef01234567';
    for (const file of [`${fixture}/tokenizer.json`, `${fixture}/tokenizer_config.json`]) {
      expect(isIgnored(file), file).toBe(false);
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

  // 이슈·PR 본문 초안은 루트의 /.drafts/에만 둔다 (CLAUDE.md 참고)
  it('/.drafts/는 루트 고정 패턴으로 선언한다 (하위 경로의 .drafts는 무시하지 않는다)', () => {
    expect(lines).toContain('/.drafts/');
    expect(lines).not.toContain('.drafts/');
    expect(lines).not.toContain('.drafts');
    expect(lines).not.toContain('**/.drafts/');
  });

  // vitest JSON 리포트에는 로컬 절대 경로가 들어가므로 루트의 /.vitest/ 아래는 커밋하지 않는다
  it('/.vitest/는 루트 고정 패턴으로 선언한다 (하위 경로의 .vitest는 무시하지 않는다)', () => {
    expect(lines).toContain('/.vitest/');
    expect(lines).not.toContain('.vitest/');
    expect(lines).not.toContain('**/.vitest/');
  });

  it('git check-ignore: 루트의 .vitest 리포트(.vitest/json/output.json)는 무시한다', () => {
    for (const file of ['.vitest/json/output.json', '.vitest/results.json', '.vitest/cache/x']) {
      expect(isIgnored(file), file).toBe(true);
    }
  });

  it('git check-ignore: 루트가 아닌 .vitest 경로와 비슷한 이름의 소스는 무시하지 않는다 (앵커링)', () => {
    for (const file of ['apps/web/.vitest/x.json', 'docs/.vitest/x.json', 'vitest.config.ts', 'apps/web/vitest.config.ts']) {
      expect(isIgnored(file), file).toBe(false);
    }
  });

  it('git check-ignore: 루트의 .drafts 초안 파일은 무시한다', () => {
    for (const file of ['.drafts/issue-example.md', '.drafts/pr-example.md', '.drafts/release-example.md']) {
      expect(isIgnored(file), file).toBe(true);
    }
  });

  it('git check-ignore: 루트가 아닌 .drafts 경로는 무시하지 않는다 (앵커링)', () => {
    for (const file of ['docs/.drafts/x.md', 'apps/web/.drafts/issue-example.md', 'drafts/issue-example.md']) {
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

  it('.PHONY 목록과 help에 tokenizers 타깃이 있다', () => {
    const phony = /^\.PHONY:(.*)$/m.exec(readRootFile('Makefile'))?.[1] ?? '';
    expect(phony.trim().split(/\s+/)).toContain('tokenizers');
    const output = execFileSync('make', ['help'], { cwd: WORKSPACE_ROOT, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '' } });
    expect(output).toMatch(/tokenizers\s.*토크나이저/);
  });

  it('tokenizers 타깃은 빌드한 뒤 @lcc/adapters의 tokenizers 스크립트를 실행한다', () => {
    const output = makeDryRun('tokenizers');
    expect(output).toContain('pnpm build');
    expect(output).toContain('pnpm --filter @lcc/adapters run tokenizers');
    expect(output.indexOf('pnpm build')).toBeLessThan(output.indexOf('pnpm --filter @lcc/adapters run tokenizers'));
    const adapters: unknown = JSON.parse(readRootFile('packages/adapters/package.json'));
    const scripts: unknown = typeof adapters === 'object' && adapters !== null && 'scripts' in adapters ? adapters.scripts : undefined;
    const tokenizersScript: unknown = typeof scripts === 'object' && scripts !== null && 'tokenizers' in scripts ? scripts.tokenizers : undefined;
    expect(tokenizersScript).toContain('dist/cli/fetch-tokenizers.js');
  });

  it('setup은 pnpm build 뒤, git 훅 설치 전에 토크나이저를 받고 SKIP_TOKENIZERS=1이면 건너뛰는 분기가 있다', () => {
    const output = makeDryRun('setup');
    const build = output.indexOf('pnpm build');
    const tokenizers = output.indexOf('pnpm --filter @lcc/adapters run tokenizers');
    const hooks = output.indexOf('lefthook install');
    expect(build).toBeGreaterThanOrEqual(0);
    expect(tokenizers).toBeGreaterThan(build);
    expect(hooks).toBeGreaterThan(tokenizers);
    expect(output).toContain('SKIP_TOKENIZERS');
    expect(output).toContain('${SKIP_TOKENIZERS:-0}');
  });

  it('토크나이저 다운로드는 setup/tokenizers에서만 실행된다 (test, test-unit, dev, build, typecheck, lint는 받지 않는다) (T8)', () => {
    for (const target of ['test', 'test-unit', 'build', 'typecheck', 'lint', 'dev']) {
      expect(makeDryRun(target), target).not.toContain('run tokenizers');
    }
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

// GitHub 이슈·PR 템플릿, SECURITY.md, CLAUDE.md의 정적 검사 (공개 저장소 규칙: CLAUDE.md, ADR-020).
// 파일 내용만 읽는다. 이슈를 만들거나 gh를 호출하지 않는다.
const ISSUE_TEMPLATE_DIR = '.github/ISSUE_TEMPLATE';
const ISSUE_TEMPLATE_NAMES = ['feature.md', 'bug.md', 'task.md'] as const;
const PR_TEMPLATE = '.github/pull_request_template.md';
const RELEASE_PR_TEMPLATE = '.github/PULL_REQUEST_TEMPLATE/release.md';
// GitHub 저장소에 기본으로 있는 라벨만 허용한다 (없는 라벨은 이슈 생성 시 무시되거나 오류가 난다)
const GITHUB_DEFAULT_LABELS: readonly string[] = ['enhancement', 'bug'];

// 맨 앞 YAML front matter를 단순 `key: value`로 파싱한다 (테스트 패키지에 YAML 의존성이 없다)
function parseFrontMatter(content: string): ReadonlyMap<string, string> | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(content);
  if (match?.[1] === undefined) {
    return undefined;
  }
  const entries: [string, string][] = [];
  for (const line of match[1].split(/\r?\n/)) {
    const pair = /^([A-Za-z_][\w-]*):[ \t]*(.*)$/.exec(line);
    if (pair !== null) {
      entries.push([pair[1] ?? '', (pair[2] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2')]);
    }
  }
  return new Map(entries);
}

// `## 제목` 아래 본문 (다음 `## ` 헤딩 전까지). 코드/주석 안의 헤딩은 고려하지 않는다.
function markdownSection(content: string, heading: string): string | undefined {
  const lines = content.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start < 0) {
    return undefined;
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
}

describe('.github/ISSUE_TEMPLATE', () => {
  it('config.yml은 빈 이슈를 막는다 (blank_issues_enabled: false)', () => {
    const active = readRootFile(`${ISSUE_TEMPLATE_DIR}/config.yml`)
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'));
    const values = active.filter((line) => line.startsWith('blank_issues_enabled:'));

    expect(values).toHaveLength(1);
    expect(values[0]?.replace(/\s+#.*$/, '').trim()).toBe('blank_issues_enabled: false');
  });

  it('템플릿은 feature, bug, task 세 개이며 config.yml 외 다른 파일이 없다', () => {
    // Finder 등이 만드는 점 파일(.DS_Store)은 gitignore 대상이므로 목록에서 제외한다
    const files = readdirSync(path.join(WORKSPACE_ROOT, ISSUE_TEMPLATE_DIR))
      .filter((name) => !name.startsWith('.'))
      .sort();
    expect(files).toEqual(['bug.md', 'config.yml', 'feature.md', 'task.md']);
  });

  for (const name of ISSUE_TEMPLATE_NAMES) {
    const file = `${ISSUE_TEMPLATE_DIR}/${name}`;

    it(`${name}: YAML front matter에 비어 있지 않은 name과 about이 있다`, () => {
      const meta = parseFrontMatter(readRootFile(file));

      expect(meta, `${file}에 front matter가 없다`).toBeDefined();
      expect(meta?.get('name')?.trim() ?? '').not.toBe('');
      expect(meta?.get('about')?.trim() ?? '').not.toBe('');
    });

    it(`${name}: labels는 비어 있거나 GitHub 기본 라벨(enhancement, bug)만 쓴다`, () => {
      const labels = (parseFrontMatter(readRootFile(file))?.get('labels') ?? '')
        .split(',')
        .map((label) => label.trim())
        .filter((label) => label !== '');

      for (const label of labels) {
        expect(GITHUB_DEFAULT_LABELS, label).toContain(label);
      }
    });

    it(`${name}: 공개 저장소 확인 섹션에 체크 항목이 있다`, () => {
      const section = markdownSection(readRootFile(file), '공개 저장소 확인');

      expect(section, `${file}에 \`## 공개 저장소 확인\` 섹션이 없다`).toBeDefined();
      expect(section, file).toMatch(/^- \[ \] \S/m);
    });

    it(`${name}: 공개 저장소 안내 주석이 있고 본문에 YAML front matter 구분선이 한 쌍뿐이다`, () => {
      const content = readRootFile(file);
      expect(content).toContain('공개 저장소');
      expect(content.split(/\r?\n/).filter((line) => line === '---')).toHaveLength(2);
    });
  }

  it('feature는 enhancement, bug는 bug 라벨을 쓴다 (CLAUDE.md의 gh issue create --label 규칙과 일치)', () => {
    expect(parseFrontMatter(readRootFile(`${ISSUE_TEMPLATE_DIR}/feature.md`))?.get('labels')).toBe('enhancement');
    expect(parseFrontMatter(readRootFile(`${ISSUE_TEMPLATE_DIR}/bug.md`))?.get('labels')).toBe('bug');
  });
});

describe('.github PR 템플릿', () => {
  it('기본 PR 템플릿의 관련 이슈 섹션에 Closes #가 있다', () => {
    const section = markdownSection(readRootFile(PR_TEMPLATE), '관련 이슈');

    expect(section, '`## 관련 이슈` 섹션이 없다').toBeDefined();
    expect(section).toContain('Closes #');
  });

  it('기본 PR 템플릿과 release 템플릿 모두 공개 저장소 체크리스트 섹션에 체크 항목이 있다', () => {
    for (const file of [PR_TEMPLATE, RELEASE_PR_TEMPLATE]) {
      const section = markdownSection(readRootFile(file), '공개 저장소 체크리스트');

      expect(section, `${file}에 \`## 공개 저장소 체크리스트\` 섹션이 없다`).toBeDefined();
      expect(section, file).toMatch(/^- \[ \] \S/m);
    }
  });

  // Closes #N은 기본 브랜치를 대상으로 하는 PR에서만 동작한다. CLAUDE.md가 develop을 기본 브랜치로 선언해야 템플릿이 일관된다.
  it('CLAUDE.md는 develop을 GitHub 기본 브랜치로 선언한다 (기본 PR 템플릿의 Closes #와 일관)', () => {
    const claude = readRootFile('CLAUDE.md');

    expect(claude).toMatch(/^\| `develop` \|.*GitHub default branch/m);
    expect(claude).toMatch(/Default branch:\s*\*\*`develop`\*\*/);
    expect(claude).not.toMatch(/Default branch:\s*\*\*`main`\*\*/);
  });

  it('release 템플릿에는 Closes # 자동 종료 구문이 없다 (develop -> main 승격 PR)', () => {
    expect(readRootFile(RELEASE_PR_TEMPLATE)).not.toContain('Closes #');
  });
});

describe('공개 저장소 개인정보 검사 (.github, SECURITY.md, CLAUDE.md)', () => {
  // 기존 테스트에는 추적 파일 전체를 훑는 개인정보 검사가 없어 이 경로를 직접 검사한다.
  function listFiles(relativeDir: string): string[] {
    // 점 파일(.DS_Store 등)은 gitignore 대상이며 바이너리일 수 있어 제외한다
    return readdirSync(path.join(WORKSPACE_ROOT, relativeDir), { withFileTypes: true })
      .filter((entry) => !entry.name.startsWith('.'))
      .flatMap((entry) => {
        const relative = `${relativeDir}/${entry.name}`;
        return entry.isDirectory() ? listFiles(relative) : [relative];
      });
  }

  const files = ['SECURITY.md', 'CLAUDE.md', ...listFiles('.github')];

  // 이메일은 예약 도메인(example 계열, .invalid)만 허용한다
  const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;
  const RESERVED_EMAIL_DOMAIN = /(^|\.)example(\.[a-z]+)?$|\.invalid$/i;

  function escapeRegExp(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // 위반 항목 설명 목록 (비어 있어야 통과)
  function findPersonalData(content: string, extraTerms: readonly string[]): string[] {
    const found: string[] = [];
    for (const match of content.matchAll(/(?:\/Users\/|\/home\/)[^\s/`'")]+|[A-Za-z]:\\Users\\[^\s\\]+/g)) {
      found.push(`홈 경로: ${match[0]}`);
    }
    for (const match of content.matchAll(EMAIL)) {
      if (!RESERVED_EMAIL_DOMAIN.test(match[1] ?? '')) {
        found.push(`이메일: ${match[0]}`);
      }
    }
    for (const term of extraTerms) {
      // 단어 경계로 비교한다 (사용자 이름이 다른 단어의 일부일 때는 위반이 아니다). 홈 디렉터리는 경로 전체를 그대로 찾는다.
      const pattern = term.startsWith('/') ? escapeRegExp(term) : `\\b${escapeRegExp(term)}\\b`;
      if (new RegExp(pattern, 'i').test(content)) {
        found.push('실행 환경의 사용자 이름 또는 홈 디렉터리');
      }
    }
    return found;
  }

  // 실행 중인 사용자의 이름·홈 디렉터리가 새어 들어갔는지도 본다 (값을 코드에 적지 않고 런타임에 얻는다).
  // 일반 단어와 겹치는 계정 이름(node, user, app, dev, ci 등)은 오탐이 나므로 제외한다.
  const GENERIC_ACCOUNT_NAMES: ReadonlySet<string> = new Set(['node', 'user', 'users', 'app', 'apps', 'dev', 'root', 'runner', 'ci', 'admin', 'ubuntu', 'builder', 'build', 'test', 'default', 'docker', 'vscode', 'github', 'home']);

  function usableEnvironmentTerms(candidates: readonly (string | undefined)[]): string[] {
    return candidates.filter((term): term is string => term !== undefined && term.length >= 3 && !GENERIC_ACCOUNT_NAMES.has(term.toLowerCase()));
  }

  // passwd 항목이 없는 uid(예: docker run --user 1001)에서는 os.userInfo()가 예외를 던진다. 그때는 이름 검사를 건너뛴다.
  function currentUserName(): string | undefined {
    try {
      return os.userInfo().username;
    } catch {
      return undefined;
    }
  }

  const environmentTerms = usableEnvironmentTerms([currentUserName(), os.homedir()]);

  it('검사 대상 파일에 필요한 경로가 모두 포함된다', () => {
    expect(files).toEqual(
      expect.arrayContaining(['SECURITY.md', 'CLAUDE.md', '.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE/release.md', '.github/ISSUE_TEMPLATE/config.yml', '.github/ISSUE_TEMPLATE/feature.md', '.github/ISSUE_TEMPLATE/bug.md', '.github/ISSUE_TEMPLATE/task.md']),
    );
  });

  it('탐지기가 예시 값으로 만든 홈 경로, 이메일, 실행 환경 값을 실제로 잡아낸다', () => {
    expect(findPersonalData('경로 /Users/example_user/project', [])).toHaveLength(1);
    expect(findPersonalData('경로 /home/example_user/project', [])).toHaveLength(1);
    expect(findPersonalData('경로 C:\\Users\\example_user\\project', [])).toHaveLength(1);
    expect(findPersonalData('문의 example_user@corp.test', [])).toHaveLength(1);
    expect(findPersonalData('문의 example_user@users.example.com', [])).toHaveLength(0);
    expect(findPersonalData('문의 example_user@mail.example', [])).toHaveLength(0);
    expect(findPersonalData('문의 example_user@mail.invalid', [])).toHaveLength(0);
    expect(findPersonalData('example_user의 노트북', ['example_user'])).toHaveLength(1);
    expect(findPersonalData('개인정보 없는 문장', ['example_user'])).toHaveLength(0);
  });

  it('실행 환경 사용자 이름은 단어 단위로만 비교하고, 일반적인 계정 이름은 검사 대상에서 뺀다', () => {
    // 다른 단어의 일부는 위반이 아니다
    expect(findPersonalData('example_users 목록', ['example_user'])).toHaveLength(0);
    expect(findPersonalData('my-example_user-x 목록', ['example_user'])).toHaveLength(1);
    expect(findPersonalData('/work/example_home/x', ['/work/example_home'])).toHaveLength(1);
    // node, dev, user, app, ci 같은 이름은 `Node.js`, `make dev`, `apps/api`와 겹치므로 제외한다
    expect(usableEnvironmentTerms(['node', 'Dev', 'user', 'app', 'ci', 'root', 'runner', 'example_user', undefined, 'ab'])).toEqual(['example_user']);
    expect(findPersonalData('Node.js, make dev, apps/api, develop', usableEnvironmentTerms(['node', 'dev', 'app', 'ci']))).toEqual([]);
  });

  for (const file of files) {
    it(`${file}: 홈 경로, 이메일, 실행 환경의 사용자 이름이 없다`, () => {
      expect(findPersonalData(readRootFile(file), environmentTerms), file).toEqual([]);
    });
  }
});

describe('문서 링크와 경로 참조', () => {
  // 마크다운 링크 `[텍스트](대상)`의 상대 경로 대상 (URL, 앵커 전용, mailto는 제외하고 #앵커는 떼어낸다)
  function relativeLinkTargets(content: string): string[] {
    const targets: string[] = [];
    for (const match of content.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = (match[1] ?? '').split('#')[0] ?? '';
      if (target !== '' && !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) {
        targets.push(target);
      }
    }
    return targets;
  }

  // PR·이슈 본문의 상대 링크는 템플릿 위치가 아니라 PR/이슈 페이지 URL 기준으로 해석되어 깨진다. 백틱 경로로만 참조한다.
  it('이슈·PR 템플릿 본문에는 마크다운 상대 링크가 없다 (렌더링되면 깨진다)', () => {
    const templates = [PR_TEMPLATE, RELEASE_PR_TEMPLATE, ...ISSUE_TEMPLATE_NAMES.map((name) => `${ISSUE_TEMPLATE_DIR}/${name}`)];
    for (const file of templates) {
      expect(relativeLinkTargets(readRootFile(file)), file).toEqual([]);
    }
  });

  it('release 템플릿이 참조하는 백틱 경로(docs/design/RUNBOOK.md)는 존재하는 파일이다', () => {
    const refs = backtickedRepoPaths(readRootFile(RELEASE_PR_TEMPLATE));

    expect(refs).toContain('docs/design/RUNBOOK.md');
    for (const ref of refs) {
      expect(existsSync(path.join(WORKSPACE_ROOT, ref)), ref).toBe(true);
    }
  });

  // 백틱 안의 저장소 경로 참조 (docs/, .github/, SECURITY.md). 플레이스홀더(<...>)와 .drafts/는 실제 파일이 아니므로 제외한다.
  function backtickedRepoPaths(content: string): string[] {
    const found: string[] = [];
    for (const match of content.matchAll(/`([^`\s]+)`/g)) {
      const token = match[1] ?? '';
      if (/^(docs\/|\.github\/)[\w./-]+$/.test(token) || token === 'SECURITY.md') {
        found.push(token);
      }
    }
    return [...new Set(found)];
  }

  it('CLAUDE.md가 언급하는 docs/, .github/, SECURITY.md 경로가 모두 존재한다', () => {
    const refs = backtickedRepoPaths(readRootFile('CLAUDE.md'));

    // 추출이 비어서 통과하지 않도록 핵심 참조는 반드시 잡혀야 한다
    expect(refs).toEqual(
      expect.arrayContaining(['docs/PROJECT_CONTEXT.md', 'docs/PROJECT_STATUS.md', 'docs/DECISIONS.md', 'docs/features/', 'SECURITY.md', '.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE/release.md', '.github/ISSUE_TEMPLATE/']),
    );
    for (const ref of refs) {
      expect(existsSync(path.join(WORKSPACE_ROOT, ref)), ref).toBe(true);
    }
  });

  it('CLAUDE.md가 언급하는 이슈 템플릿 파일(feature.md, bug.md, task.md)이 .github/ISSUE_TEMPLATE에 있다', () => {
    const content = readRootFile('CLAUDE.md');
    for (const name of ISSUE_TEMPLATE_NAMES) {
      expect(content, name).toContain(`\`${name}\``);
      expect(existsSync(path.join(WORKSPACE_ROOT, ISSUE_TEMPLATE_DIR, name)), name).toBe(true);
    }
  });

  it('CLAUDE.md, SECURITY.md의 마크다운 상대 링크는 존재하는 파일을 가리킨다', () => {
    for (const file of ['CLAUDE.md', 'SECURITY.md']) {
      for (const target of relativeLinkTargets(readRootFile(file))) {
        expect(existsSync(path.resolve(WORKSPACE_ROOT, path.dirname(file), target)), `${file}: ${target}`).toBe(true);
      }
    }
  });
});
