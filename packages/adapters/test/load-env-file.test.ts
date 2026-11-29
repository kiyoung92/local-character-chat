import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadRuntimeEnv, mergeEnv, readEnvFile } from '../src/index.js';
import { makeTempDir, registerTempDirCleanup } from './support.js';

registerTempDirCleanup();

describe('readEnvFile', () => {
  it('파일이 없으면 빈 객체를 돌려준다', async () => {
    const dir = await makeTempDir();
    const result = readEnvFile(path.join(dir, '.env'));
    expect(result).toEqual({ ok: true, value: {} });
  });

  it('KEY=VALUE, 따옴표, 주석을 파싱한다', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, '.env');
    await writeFile(file, '# 주석\nAPI_PORT=3100\nKAFKA_CLIENT_ID="my client"\nEMPTY=\n');

    const result = readEnvFile(file);

    expect(result).toEqual({ ok: true, value: { API_PORT: '3100', KAFKA_CLIENT_ID: 'my client', EMPTY: '' } });
  });

  it('읽을 수 없으면(디렉터리 등) 파일 이름과 사유 코드만 담은 오류를 돌려준다', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, '.env');
    await mkdir(file);

    const result = readEnvFile(file);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.kind).toBe('env_file_unreadable');
      expect(result.error.message).toBe('cannot read .env (EISDIR)');
      // 전체 경로(홈 디렉터리 등)를 메시지에 싣지 않는다
      expect(result.error.message).not.toContain(dir);
    }
  });
});

describe('mergeEnv', () => {
  it('process 환경 변수가 .env 파일 값보다 우선한다', () => {
    expect(mergeEnv({ A: 'file', B: 'file' }, { B: 'process', C: 'process' })).toEqual({
      A: 'file',
      B: 'process',
      C: 'process',
    });
  });

  it('원본 객체를 변경하지 않는다', () => {
    const fileEnv = { A: '1' };
    const processEnv = { B: '2' };
    mergeEnv(fileEnv, processEnv);
    expect(fileEnv).toEqual({ A: '1' });
    expect(processEnv).toEqual({ B: '2' });
  });
});

describe('loadRuntimeEnv', () => {
  it('워크스페이스 루트의 .env와 주어진 process 환경을 병합한다', async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, '.env'), 'API_PORT=3100\nLOG_LEVEL=debug\n');

    const result = loadRuntimeEnv(dir, { LOG_LEVEL: 'warn' });

    expect(result).toEqual({ ok: true, value: { API_PORT: '3100', LOG_LEVEL: 'warn' } });
  });

  it('.env가 없어도 process 환경만으로 성공한다', async () => {
    const dir = await makeTempDir();
    expect(loadRuntimeEnv(dir, { A: '1' })).toEqual({ ok: true, value: { A: '1' } });
  });

  it('.env를 읽을 수 없으면 오류를 전달한다', async () => {
    const dir = await makeTempDir();
    await mkdir(path.join(dir, '.env'));
    const result = loadRuntimeEnv(dir, {});
    expect(result.ok).toBe(false);
  });

  it('process.env를 변경하지 않는다', async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, '.env'), 'LCC_TEST_ONLY_FROM_FILE=example-value\n');

    loadRuntimeEnv(dir, {});

    expect(process.env['LCC_TEST_ONLY_FROM_FILE']).toBeUndefined();
  });
});
