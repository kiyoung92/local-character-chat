import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { distEntry, runNode, serverEnv } from '@lcc/testing';
import { afterEach, describe, expect, it } from 'vitest';

// AC13, AC14: 잘못된 환경 변수/설정이면 어디에도 연결하지 않고 비정상 종료한다 (api dist)

const SECRET = 'example-secret-value-never-printed';
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function writeTemp(name: string, content: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lcc-api-config-'));
  tempDirs.push(dir);
  const file = path.join(dir, name);
  await writeFile(file, content);
  return file;
}

// 기본 환경(연결 불가 주소)에 덮어쓸 값을 얹는다
function env(overrides: Record<string, string>): Record<string, string> {
  return serverEnv({
    DATABASE_URL: `postgres://example_user:${SECRET}@127.0.0.1:1/lcc`,
    ...overrides,
  });
}

describe('api: 환경 변수 검증 (AC13)', () => {
  const entry = (): string => distEntry('apps/api/dist/main.js');

  it('API_PORT=abc이면 종료 코드 1이고 변수 이름만 출력하며 비밀 값은 출력하지 않는다', async () => {
    const result = await runNode(entry(), env({ API_PORT: 'abc' }), { timeoutMs: 20_000 });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('API_PORT');
    expect(result.stderr).toContain('invalid environment');
    expect(result.stderr).not.toContain('abc');
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(SECRET);
  });

  it('DATABASE_URL이 postgres URL이 아니면 종료 코드 1이고 값(비밀 포함)을 출력하지 않는다', async () => {
    const result = await runNode(entry(), env({ DATABASE_URL: `mysql://example_user:${SECRET}@db.example:3306/app` }));

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL');
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(SECRET);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain('db.example');
  });

  it('여러 변수가 틀리면 모두 보고한다', async () => {
    const result = await runNode(entry(), env({ API_PORT: '70000', LOG_LEVEL: 'loud', HEALTH_TIMEOUT_MS: '5' }));

    expect(result.exitCode).toBe(1);
    for (const name of ['API_PORT', 'LOG_LEVEL', 'HEALTH_TIMEOUT_MS']) {
      expect(result.stderr, name).toContain(name);
    }
  });

  it('검증에 실패하면 연결을 시도하지 않고 빠르게 끝난다 (연결 시도라면 수 초가 걸린다)', async () => {
    const result = await runNode(entry(), env({ API_PORT: 'abc', KAFKA_BROKERS: '192.0.2.1:9092' }), { timeoutMs: 20_000 });

    expect(result.exitCode).toBe(1);
    expect(result.elapsedMs).toBeLessThan(5_000);
  });
});

describe('api: 설정 파일 검증 (AC14)', () => {
  const entry = (): string => distEntry('apps/api/dist/main.js');

  it('models.yaml의 기본값이 알 수 없는 프로필을 가리키면 경로가 담긴 오류와 함께 종료 코드 1이다', async () => {
    const file = await writeTemp(
      'models.yaml',
      `defaults: { chat: ghost, summarize: ghost, embed: ghost, image: ghost }
profiles:
  - { id: bge-m3, kind: embed, provider: ollama, model: bge-m3, dim: 1024 }
`,
    );

    const result = await runNode(entry(), env({ MODELS_CONFIG_PATH: file }), { timeoutMs: 20_000 });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(file);
    expect(result.stderr).toContain('defaults.chat');
    expect(result.stderr).toContain('unknown profile "ghost"');
    expect(result.elapsedMs).toBeLessThan(5_000);
  });

  it('models.yaml이 없으면 종료 코드 1이고 읽을 수 없다고 알린다', async () => {
    const result = await runNode(entry(), env({ MODELS_CONFIG_PATH: path.join(os.tmpdir(), 'lcc-does-not-exist', 'models.yaml') }));

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('cannot read file (ENOENT)');
  });

  it('YAML 문법이 깨져도 종료 코드 1이다', async () => {
    const file = await writeTemp('models.yaml', 'defaults: [unclosed\n');

    const result = await runNode(entry(), env({ MODELS_CONFIG_PATH: file }));

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('invalid YAML');
  });
});

describe('api: topics.yaml 검증 (C4: api도 부팅 시 토픽 설정을 검증한다)', () => {
  const entry = (): string => distEntry('apps/api/dist/main.js');

  it('TOPICS_CONFIG_PATH의 파일이 없으면 종료 코드 1이고 읽을 수 없다고 알린다', async () => {
    const missing = path.join(os.tmpdir(), 'lcc-does-not-exist', 'topics.yaml');

    const result = await runNode(entry(), env({ TOPICS_CONFIG_PATH: missing }), { timeoutMs: 20_000 });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('cannot read file (ENOENT)');
    expect(result.stderr).toContain(missing);
    expect(result.elapsedMs).toBeLessThan(5_000);
  });

  it('topics.yaml의 YAML 문법이 깨지면 종료 코드 1이다', async () => {
    const file = await writeTemp('topics.yaml', 'topics: [unclosed\n');

    const result = await runNode(entry(), env({ TOPICS_CONFIG_PATH: file }), { timeoutMs: 20_000 });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('invalid YAML');
    expect(result.stderr).toContain(file);
  });

  it('topics.yaml이 스키마에 맞지 않으면(topics 누락) 경로가 담긴 오류와 함께 종료 코드 1이다', async () => {
    const file = await writeTemp('topics.yaml', 'defaults: { partitions: 3, replication_factor: 1, retention_ms: 1000 }\n');

    const result = await runNode(entry(), env({ TOPICS_CONFIG_PATH: file }), { timeoutMs: 20_000 });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(file);
    expect(result.elapsedMs).toBeLessThan(5_000);
  });

  it('토픽 설정이 틀려도 비밀 값은 출력하지 않고 서버를 띄우지 않는다', async () => {
    const file = await writeTemp('topics.yaml', 'topics: []\ndefaults: nope\n');

    const result = await runNode(entry(), env({ TOPICS_CONFIG_PATH: file }), { timeoutMs: 20_000 });

    expect(result.exitCode).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(SECRET);
    expect(result.stdout).not.toContain('api listening');
  });
});

describe('api: WEB_DEV_PORT 검증', () => {
  it('WEB_DEV_PORT=0이면 종료 코드 1이고 변수 이름만 출력한다', async () => {
    const result = await runNode(distEntry('apps/api/dist/main.js'), env({ WEB_DEV_PORT: '0' }), { timeoutMs: 20_000 });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('WEB_DEV_PORT');
    expect(result.elapsedMs).toBeLessThan(5_000);
  });
});
