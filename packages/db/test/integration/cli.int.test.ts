import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { LOCAL_USER_ID } from '@lcc/shared';
import { distEntry, getFreePort, runNode, serverEnv } from '@lcc/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { countRows, createSandboxWorkspace, startEmptyDatabase } from './support.js';
import type { SandboxWorkspace, TestDatabase } from './support.js';

// make migrate / make seed: 빌드 산출물(dist/cli)을 실제 프로세스로 실행해 검증한다 (AC3, AC4, AC13)

let database: TestDatabase;

beforeAll(async () => {
  database = await startEmptyDatabase();
});

afterAll(async () => {
  await database.stop();
});

function cliEnv(databaseUrl: string): Record<string, string> {
  return serverEnv({ DATABASE_URL: databaseUrl });
}

describe('migrate CLI', () => {
  it('빈 DB에 적용하고, 다시 실행해도 종료 코드 0이며 마이그레이션 기록은 4건이다', async () => {
    const entry = distEntry('packages/db/dist/cli/migrate.js');

    const first = await runNode(entry, cliEnv(database.postgres.url));
    const second = await runNode(entry, cliEnv(database.postgres.url));

    expect(first.exitCode, first.stderr).toBe(0);
    expect(first.stdout).toContain('migrate: database is up to date');
    expect(second.exitCode, second.stderr).toBe(0);
    expect(await countRows(database.client.pool, 'drizzle.__drizzle_migrations')).toBe(4);
    const tables = await database.client.pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
    );
    expect(tables.rows[0]?.count).toBe('26');
  });
});

describe('seed CLI', () => {
  it('두 번 실행해도 users에는 local 사용자 한 행뿐이다', async () => {
    const entry = distEntry('packages/db/dist/cli/seed.js');

    const first = await runNode(entry, cliEnv(database.postgres.url));
    const second = await runNode(entry, cliEnv(database.postgres.url));

    expect(first.exitCode, first.stderr).toBe(0);
    expect(first.stdout).toContain('seed: created local user');
    expect(second.exitCode, second.stderr).toBe(0);
    expect(second.stdout).toContain('seed: local user already exists');
    const rows = await database.client.pool.query<{ id: string; display_name: string }>('SELECT id, display_name FROM users');
    expect(rows.rows).toEqual([{ id: LOCAL_USER_ID, display_name: 'local' }]);
  });
});

describe('CLI 환경 변수 검증과 연결 실패 (AC13)', () => {
  const SECRET = 'example-cli-secret-value';

  for (const cli of ['migrate', 'seed']) {
    it(`${cli}: 잘못된 DATABASE_URL이면 어디에도 연결하지 않고 종료 코드 1, 변수 이름만 출력한다`, async () => {
      const result = await runNode(distEntry(`packages/db/dist/cli/${cli}.js`), cliEnv(`mysql://example_user:${SECRET}@127.0.0.1:3306/db`));

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('DATABASE_URL');
      expect(`${result.stdout}\n${result.stderr}`).not.toContain(SECRET);
    });

    it(`${cli}: DATABASE_URL이 빈 값이면 (루트 .env의 값을 덮어쓴다) 종료 코드 1이다`, async () => {
      // 빈 문자열도 process.env가 .env보다 우선하므로, 개발자의 .env 유무와 관계없이 같은 결과가 나온다
      const result = await runNode(distEntry(`packages/db/dist/cli/${cli}.js`), cliEnv(''));

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('DATABASE_URL');
    });

    it(`${cli}: 연결할 수 없으면 종료 코드 1이며 비밀번호를 출력하지 않는다`, async () => {
      const port = await getFreePort();
      const result = await runNode(distEntry(`packages/db/dist/cli/${cli}.js`), cliEnv(`postgres://example_user:${SECRET}@127.0.0.1:${String(port)}/lcc`));

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`${cli}: failed`);
      expect(`${result.stdout}\n${result.stderr}`).not.toContain(SECRET);
    });
  }
});

// 임시 워크스페이스(복사한 dist CLI + 가짜 .env)로 .env 처리를 검증한다. 개발자의 실제 .env는 건드리지 않는다.
describe('CLI .env 처리', () => {
  const SECRET = 'example-envfile-secret-marker';
  const sandboxes: SandboxWorkspace[] = [];

  afterEach(async () => {
    await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.cleanup()));
  });

  async function sandbox(): Promise<SandboxWorkspace> {
    const created = await createSandboxWorkspace();
    sandboxes.push(created);
    return created;
  }

  // DATABASE_URL을 process.env에 주지 않아 .env가 쓰이는지 확인한다
  const envWithoutDatabaseUrl = (): Record<string, string> => serverEnv({});

  for (const cli of ['migrate', 'seed'] as const) {
    it(`${cli}: .env를 읽을 수 없으면(디렉터리 등) 고정된 정리 메시지로 종료 코드 1이다`, async () => {
      const workspace = await sandbox();
      // 읽을 수 없는 .env: existsSync는 true지만 readFileSync가 EISDIR로 실패한다. 안에 비밀 표식을 둔다.
      await mkdir(path.join(workspace.root, '.env'));
      await writeFile(path.join(workspace.root, '.env', `${SECRET}.txt`), SECRET);

      const result = await runNode(workspace.cliEntry(cli), envWithoutDatabaseUrl(), { timeoutMs: 20_000 });

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe(`${cli}: cannot read or parse .env (EISDIR)`);
      // 원인 오류의 메시지/스택/경로는 출력하지 않는다
      expect(`${result.stdout}\n${result.stderr}`).not.toContain(SECRET);
      expect(result.stderr).not.toContain(workspace.root);
      expect(result.stderr).not.toContain('at ');
    });

    it(`${cli}: .env를 읽지 못해도 process.env의 DATABASE_URL이 있으면 .env 오류가 먼저 보고된다 (조용히 무시하지 않는다)`, async () => {
      const workspace = await sandbox();
      await mkdir(path.join(workspace.root, '.env'));

      const result = await runNode(workspace.cliEntry(cli), cliEnv(database.postgres.url), { timeoutMs: 20_000 });

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('cannot read or parse .env');
    });
  }

  it('migrate: 정상 .env의 DATABASE_URL을 읽어 적용한다 (process.env에는 없음)', async () => {
    const workspace = await sandbox();
    const target = await startEmptyDatabase();
    try {
      await writeFile(path.join(workspace.root, '.env'), `# 주석\nDATABASE_URL=${target.postgres.url}\n`);

      const result = await runNode(workspace.cliEntry('migrate'), envWithoutDatabaseUrl(), { timeoutMs: 60_000 });

      expect(result.exitCode, result.stderr).toBe(0);
      expect(await countRows(target.client.pool, 'drizzle.__drizzle_migrations')).toBe(4);
    } finally {
      await target.stop();
    }
  });

  it('process.env가 .env보다 우선한다 (.env의 잘못된 URL은 무시된다)', async () => {
    const workspace = await sandbox();
    await writeFile(path.join(workspace.root, '.env'), `DATABASE_URL=mysql://example_user:${SECRET}@127.0.0.1:1/x\n`);

    const result = await runNode(workspace.cliEntry('seed'), cliEnv(database.postgres.url), { timeoutMs: 30_000 });

    expect(result.exitCode, result.stderr).toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).not.toContain(SECRET);
  });

  it('.env에도 process.env에도 DATABASE_URL이 없으면 변수 이름으로 안내한다', async () => {
    const workspace = await sandbox();
    await writeFile(path.join(workspace.root, '.env'), 'OTHER=1\n');

    const result = await runNode(workspace.cliEntry('migrate'), envWithoutDatabaseUrl(), { timeoutMs: 20_000 });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL');
  });
});

describe('migrate CLI 연결의 서버 측 제한 시간', () => {
  const sandboxes: SandboxWorkspace[] = [];

  afterEach(async () => {
    await Promise.all(sandboxes.splice(0).map((sandbox) => sandbox.cleanup()));
  });

  // 마이그레이션 중 세션의 설정값을 테이블에 기록하는 추가 마이그레이션 (복사본에만 추가한다)
  const PROBE_SQL = `CREATE TABLE timeout_probe AS
  SELECT current_setting('statement_timeout') AS statement_timeout,
         current_setting('idle_in_transaction_session_timeout') AS idle_timeout;`;

  it('마이그레이션 연결은 서버(데이터베이스) 기본값과 무관하게 statement_timeout/idle_in_transaction_session_timeout을 명시적으로 0(무제한)으로 보낸다', async () => {
    const workspace = await createSandboxWorkspace({ extraMigration: { tag: '0003_timeout_probe', sql: PROBE_SQL } });
    sandboxes.push(workspace);
    const target = await startEmptyDatabase();
    try {
      // 서버(데이터베이스) 기본값을 눈에 띄는 값으로 바꾼다. 0은 시작 파라미터(options)로 명시적으로 전달되므로 이 값을 덮어쓴다.
      await target.client.pool.query("ALTER DATABASE lcc_test SET statement_timeout = '45s'");
      await target.client.pool.query("ALTER DATABASE lcc_test SET idle_in_transaction_session_timeout = '7min'");

      const result = await runNode(workspace.cliEntry('migrate'), cliEnv(target.postgres.url), { timeoutMs: 60_000 });

      expect(result.exitCode, result.stderr).toBe(0);
      const probe = await target.client.pool.query<{ statement_timeout: string; idle_timeout: string }>('SELECT * FROM timeout_probe');
      expect(probe.rows).toEqual([{ statement_timeout: '0', idle_timeout: '0' }]);
    } finally {
      await target.stop();
    }
  });

  it('서버 기본값을 바꾸지 않으면 마이그레이션 연결의 statement_timeout은 0(무제한)이다', async () => {
    const workspace = await createSandboxWorkspace({ extraMigration: { tag: '0003_timeout_probe', sql: PROBE_SQL } });
    sandboxes.push(workspace);
    const target = await startEmptyDatabase();
    try {
      const result = await runNode(workspace.cliEntry('migrate'), cliEnv(target.postgres.url), { timeoutMs: 60_000 });

      expect(result.exitCode, result.stderr).toBe(0);
      const probe = await target.client.pool.query<{ statement_timeout: string; idle_timeout: string }>('SELECT * FROM timeout_probe');
      expect(probe.rows).toEqual([{ statement_timeout: '0', idle_timeout: '0' }]);
    } finally {
      await target.stop();
    }
  });
});
