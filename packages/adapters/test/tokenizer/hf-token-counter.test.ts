import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { loadHfTokenCounter } from '../../src/index.js';
import type { TokenizerManifestEntry } from '../../src/index.js';
import { makeTempDir, registerTempDirCleanup } from '../support.js';
import { copyTinyFixture, sha256Of, tinyFixtureDir, tinyManifestEntry } from './tiny-fixture.js';

registerTempDirCleanup();

// 토크나이저 로더 (T2/T3): 성공, 파일 없음(missing), 해시 불일치(checksum_mismatch), 손상(invalid), 네트워크 미사용 (T4)

async function loadFixture() {
  const entry = await tinyManifestEntry();
  return { entry, result: await loadHfTokenCounter(tinyFixtureDir(entry), entry) };
}

// 파일 내용을 바꾼 임시 사본과, 바뀐 내용의 해시를 가진 매니페스트를 만든다 (해시는 맞고 내용만 손상된 경우)
async function corruptedFixture(file: 'tokenizer.json' | 'tokenizer_config.json', content: string): Promise<{ dir: string; entry: TokenizerManifestEntry }> {
  const base = await tinyManifestEntry();
  const cacheDir = await makeTempDir();
  const dir = await copyTinyFixture(cacheDir, base);
  await writeFile(path.join(dir, file), content);
  const entry: TokenizerManifestEntry = {
    ...base,
    files: base.files.map((spec) => (spec.name === file ? { ...spec, sha256: sha256Of(content) } : spec)),
  };
  return { dir, entry };
}

describe('loadHfTokenCounter: 성공', () => {
  it('픽스처를 읽어 TokenCounter를 돌려준다 (modelId = repo)', async () => {
    const { result } = await loadFixture();

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.modelId).toBe('example/tiny');
    }
  });

  it('어휘에 있는 단어는 단어 하나당 1토큰이고 어휘 밖 단어도 [UNK] 1토큰으로 센다', async () => {
    const { result } = await loadFixture();
    if (!result.ok) {
      throw new Error(result.error.message);
    }

    expect(result.value.count('hello')).toBe(1);
    expect(result.value.count('hello world')).toBe(2);
    expect(result.value.count('hello world example 안녕')).toBe(4);
    expect(result.value.count('hello unknownword')).toBe(2);
  });

  it('특수 토큰([BOS])은 세지 않는다 (add_special_tokens: false)', async () => {
    const { result } = await loadFixture();
    if (!result.ok) {
      throw new Error(result.error.message);
    }

    // 특수 토큰을 붙이면 3이 되는 입력이 2로 세어진다
    expect(result.value.count('hello world')).toBe(2);
  });

  it('빈 문자열은 0이고 공백만 있는 문자열은 0이다 (WhitespaceSplit)', async () => {
    const { result } = await loadFixture();
    if (!result.ok) {
      throw new Error(result.error.message);
    }

    expect(result.value.count('')).toBe(0);
    expect(result.value.count('   \n\t ')).toBe(0);
    expect(result.value.count('  hello   world  ')).toBe(2);
  });

  it('여러 번 호출해도 같은 값이고 인스턴스 상태를 공유해도 안전하다', async () => {
    const { result } = await loadFixture();
    if (!result.ok) {
      throw new Error(result.error.message);
    }

    const counts = Array.from({ length: 5 }, () => result.value.count('hello world example'));

    expect(counts).toEqual([3, 3, 3, 3, 3]);
  });
});

describe('loadHfTokenCounter: 실패는 Result로 돌려주고 던지지 않는다', () => {
  it('디렉터리가 없으면 missing이다', async () => {
    const entry = await tinyManifestEntry();
    const cacheDir = await makeTempDir();

    const result = await loadHfTokenCounter(path.join(cacheDir, 'nope'), entry);

    expect(result).toMatchObject({ ok: false, error: { kind: 'missing' } });
  });

  it('두 파일 중 하나만 없어도 missing이다', async () => {
    const entry = await tinyManifestEntry();
    const cacheDir = await makeTempDir();
    const dir = await copyTinyFixture(cacheDir, entry);
    await rm(path.join(dir, 'tokenizer_config.json'));

    const result = await loadHfTokenCounter(dir, entry);

    expect(result).toMatchObject({ ok: false, error: { kind: 'missing' } });
  });

  it('파일 내용이 매니페스트 해시와 다르면 checksum_mismatch이고 내용을 메시지에 싣지 않는다', async () => {
    const entry = await tinyManifestEntry();
    const cacheDir = await makeTempDir();
    const dir = await copyTinyFixture(cacheDir, entry);
    await writeFile(path.join(dir, 'tokenizer.json'), '{"tampered": "SECRET-MARKER-123"}');

    const result = await loadHfTokenCounter(dir, entry);

    expect(result).toMatchObject({ ok: false, error: { kind: 'checksum_mismatch' } });
    expect(JSON.stringify(result)).not.toContain('SECRET-MARKER-123');
  });

  it('tokenizer_config.json의 해시가 다르면 checksum_mismatch이다', async () => {
    const entry = await tinyManifestEntry();
    const cacheDir = await makeTempDir();
    const dir = await copyTinyFixture(cacheDir, entry);
    await writeFile(path.join(dir, 'tokenizer_config.json'), '{}');

    expect(await loadHfTokenCounter(dir, entry)).toMatchObject({ ok: false, error: { kind: 'checksum_mismatch' } });
  });

  it('해시는 맞지만 JSON이 아니면 invalid이다', async () => {
    const { dir, entry } = await corruptedFixture('tokenizer.json', 'not json at all {');

    expect(await loadHfTokenCounter(dir, entry)).toMatchObject({ ok: false, error: { kind: 'invalid' } });
  });

  it('해시는 맞지만 model 객체가 없으면 invalid이다', async () => {
    const { dir, entry } = await corruptedFixture('tokenizer.json', '{"version":"1.0"}');

    expect(await loadHfTokenCounter(dir, entry)).toMatchObject({ ok: false, error: { kind: 'invalid' } });
  });

  it('해시는 맞지만 JSON 최상위가 객체가 아니면 invalid이다', async () => {
    const { dir, entry } = await corruptedFixture('tokenizer_config.json', '[1,2,3]');

    expect(await loadHfTokenCounter(dir, entry)).toMatchObject({ ok: false, error: { kind: 'invalid' } });
  });

  it('해시는 맞지만 토크나이저 구성이 지원되지 않으면 invalid이다 (생성자 실패를 던지지 않는다)', async () => {
    const { dir, entry } = await corruptedFixture('tokenizer.json', JSON.stringify({ model: { type: 'NoSuchModel' } }));

    const result = await loadHfTokenCounter(dir, entry);

    expect(result).toMatchObject({ ok: false, error: { kind: 'invalid' } });
  });

  it('파일이 maxBytes보다 크면 읽지 않고 invalid이다', async () => {
    const entry = await tinyManifestEntry();
    const cacheDir = await makeTempDir();
    const dir = await copyTinyFixture(cacheDir, entry);
    const small: TokenizerManifestEntry = {
      ...entry,
      files: entry.files.map((spec) => (spec.name === 'tokenizer.json' ? { ...spec, maxBytes: 10 } : spec)),
    };

    expect(await loadHfTokenCounter(dir, small)).toMatchObject({ ok: false, error: { kind: 'invalid' } });
  });

  it('tokenizer.json 경로가 디렉터리이면 던지지 않고 invalid이다', async () => {
    const entry = await tinyManifestEntry();
    const dir = await makeTempDir();
    await mkdir(path.join(dir, 'tokenizer.json'));
    await writeFile(path.join(dir, 'tokenizer_config.json'), '{}');

    const result = await loadHfTokenCounter(dir, entry);

    expect(result.ok).toBe(false);
  });

  it('매니페스트에 필요한 파일 항목이 없으면 invalid이다', async () => {
    const entry = await tinyManifestEntry();

    const result = await loadHfTokenCounter(tinyFixtureDir(entry), { ...entry, files: entry.files.slice(0, 1) });

    expect(result).toMatchObject({ ok: false, error: { kind: 'invalid' } });
  });
});

describe('로더는 네트워크를 쓰지 않는다 (T4)', () => {
  it('fetch를 던지게 막아도 로딩과 카운트가 성공한다', async () => {
    const fetchStub = vi.fn(() => {
      throw new Error('network access is forbidden in this test');
    });
    vi.stubGlobal('fetch', fetchStub);
    try {
      const { result } = await loadFixture();

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.count('hello world')).toBe(2);
      }
      expect(fetchStub).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
