import { cp, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createTokenEstimator, TOKENIZER_UNAVAILABLE_MESSAGE } from '../../src/index.js';
import { makeTempDir, registerTempDirCleanup } from '../support.js';
import { copyTinyFixture, FIXTURE_CACHE_DIR, sha256Of, TINY_REPO, TINY_REVISION, tinyManifestEntry } from './tiny-fixture.js';

registerTempDirCleanup();

// 토큰 추정기 (T3, T4): 로딩 성공 시 tokenizer, 실패/누락 시 휴리스틱 + 경고 한 번 (워크스페이스 상대 경로)

function loggerStub() {
  return { warn: vi.fn() };
}

describe('createTokenEstimator', () => {
  it('파일이 있으면 method tokenizer와 tokenizerId를 돌려주고 경고하지 않는다', async () => {
    const logger = loggerStub();
    const entry = await tinyManifestEntry();

    const estimator = await createTokenEstimator({
      cacheDir: FIXTURE_CACHE_DIR,
      workspaceRoot: path.dirname(FIXTURE_CACHE_DIR),
      tokenizerId: TINY_REPO,
      manifest: [entry],
      logger,
    });

    expect(estimator.method).toBe('tokenizer');
    expect(estimator.tokenizerId).toBe(TINY_REPO);
    expect(estimator.count('hello world')).toBe(2);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('캐시 디렉터리가 없으면(missing) 휴리스틱이고 경고를 정확히 한 번 남긴다', async () => {
    const logger = loggerStub();
    const workspaceRoot = await makeTempDir();
    const entry = await tinyManifestEntry();

    const estimator = await createTokenEstimator({
      cacheDir: path.join(workspaceRoot, '.cache', 'tokenizers'),
      workspaceRoot,
      tokenizerId: TINY_REPO,
      manifest: [entry],
      logger,
    });

    expect(estimator.method).toBe('heuristic');
    expect(estimator.tokenizerId).toBeNull();
    // 휴리스틱: 'hello world' = ASCII 11자 -> ceil(11/4) = 3
    expect(estimator.count('hello world')).toBe(3);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const fields: unknown = logger.warn.mock.calls[0]?.[0];
    const message: unknown = logger.warn.mock.calls[0]?.[1];
    expect(message).toBe(TOKENIZER_UNAVAILABLE_MESSAGE);
    expect(message).toBe('tokenizer files unavailable; using heuristic token estimate (run make tokenizers)');
    expect(fields).toMatchObject({
      tokenizer: TINY_REPO,
      reason: 'missing',
      dir: path.join('.cache', 'tokenizers', 'example__tiny', TINY_REVISION),
    });
  });

  it('경고의 dir은 워크스페이스 상대 경로이고 절대 경로/홈 경로가 로그에 없다', async () => {
    const logger = loggerStub();
    const workspaceRoot = await makeTempDir();
    const entry = await tinyManifestEntry();

    await createTokenEstimator({
      cacheDir: path.join(workspaceRoot, 'cache'),
      workspaceRoot,
      tokenizerId: TINY_REPO,
      manifest: [entry],
      logger,
    });

    const serialized = JSON.stringify(logger.warn.mock.calls);
    expect(serialized).not.toContain(workspaceRoot);
    expect(serialized).not.toContain('/Users/');
    expect(serialized).not.toContain('/private/');
  });

  it('해시가 다르면(checksum_mismatch) 휴리스틱이고 경고 한 번에 reason이 checksum_mismatch다', async () => {
    const logger = loggerStub();
    const workspaceRoot = await makeTempDir();
    const entry = await tinyManifestEntry();
    const cacheDir = path.join(workspaceRoot, '.cache', 'tokenizers');
    const dir = await copyTinyFixture(cacheDir, entry);
    await writeFile(path.join(dir, 'tokenizer.json'), '{"model":{}} ');

    const estimator = await createTokenEstimator({ cacheDir, workspaceRoot, tokenizerId: TINY_REPO, manifest: [entry], logger });

    expect(estimator.method).toBe('heuristic');
    expect(estimator.tokenizerId).toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ reason: 'checksum_mismatch', tokenizer: TINY_REPO });
  });

  it('손상된 파일(해시는 맞지만 구성 불가, invalid)도 휴리스틱으로 대체하고 던지지 않는다', async () => {
    const logger = loggerStub();
    const workspaceRoot = await makeTempDir();
    const base = await tinyManifestEntry();
    const cacheDir = path.join(workspaceRoot, '.cache', 'tokenizers');
    const dir = await copyTinyFixture(cacheDir, base);
    const broken = 'not json';
    await writeFile(path.join(dir, 'tokenizer.json'), broken);
    const entry = { ...base, files: base.files.map((spec) => (spec.name === 'tokenizer.json' ? { ...spec, sha256: sha256Of(broken) } : spec)) };

    const estimator = await createTokenEstimator({ cacheDir, workspaceRoot, tokenizerId: TINY_REPO, manifest: [entry], logger });

    expect(estimator.method).toBe('heuristic');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ reason: 'invalid' });
  });

  it('매니페스트에 없는 토크나이저 ID도 휴리스틱 + 경고 한 번(not_in_manifest)이다', async () => {
    const logger = loggerStub();
    const workspaceRoot = await makeTempDir();

    const estimator = await createTokenEstimator({
      cacheDir: path.join(workspaceRoot, 'cache'),
      workspaceRoot,
      tokenizerId: 'example/not-listed',
      manifest: [await tinyManifestEntry()],
      logger,
    });

    expect(estimator.method).toBe('heuristic');
    expect(estimator.tokenizerId).toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ tokenizer: 'example/not-listed', reason: 'not_in_manifest' });
  });

  it('count를 여러 번 호출해도 경고는 늘지 않는다 (부팅 시 한 번)', async () => {
    const logger = loggerStub();
    const workspaceRoot = await makeTempDir();
    const estimator = await createTokenEstimator({
      cacheDir: path.join(workspaceRoot, 'cache'),
      workspaceRoot,
      tokenizerId: TINY_REPO,
      manifest: [await tinyManifestEntry()],
      logger,
    });

    for (let index = 0; index < 5; index += 1) {
      estimator.count('가나다');
    }

    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('캐시 디렉터리가 워크스페이스와 같으면 상대 경로 "."이 아니라 리비전 하위 경로로 남긴다', async () => {
    const logger = loggerStub();
    const workspaceRoot = await makeTempDir();

    await createTokenEstimator({ cacheDir: workspaceRoot, workspaceRoot, tokenizerId: TINY_REPO, manifest: [await tinyManifestEntry()], logger });

    expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ dir: path.join('example__tiny', TINY_REVISION) });
  });
});

describe('런타임 네트워크 금지 (T4)', () => {
  it('fetch가 던지도록 막은 상태에서 로딩 성공/실패 어느 경로도 fetch를 호출하지 않는다', async () => {
    const fetchStub = vi.fn(() => {
      throw new Error('network access is forbidden in this test');
    });
    vi.stubGlobal('fetch', fetchStub);
    try {
      const entry = await tinyManifestEntry();
      const workspaceRoot = await makeTempDir();
      await createTokenEstimator({ cacheDir: FIXTURE_CACHE_DIR, workspaceRoot: path.dirname(FIXTURE_CACHE_DIR), tokenizerId: TINY_REPO, manifest: [entry], logger: loggerStub() });
      await createTokenEstimator({ cacheDir: path.join(workspaceRoot, 'none'), workspaceRoot, tokenizerId: TINY_REPO, manifest: [entry], logger: loggerStub() });
      await createTokenEstimator({ cacheDir: workspaceRoot, workspaceRoot, tokenizerId: 'example/x', manifest: [entry], logger: loggerStub() });

      expect(fetchStub).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('임시 캐시 디렉터리로 복사한 픽스처도 같은 방식으로 로딩된다 (캐시 위치는 설정값이다)', async () => {
    const entry = await tinyManifestEntry();
    const cacheDir = await makeTempDir();
    await cp(FIXTURE_CACHE_DIR, cacheDir, { recursive: true });

    const estimator = await createTokenEstimator({ cacheDir, workspaceRoot: cacheDir, tokenizerId: TINY_REPO, manifest: [entry], logger: loggerStub() });

    expect(estimator.method).toBe('tokenizer');
  });
});
