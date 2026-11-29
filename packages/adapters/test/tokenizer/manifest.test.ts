import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  assertValidManifestEntry,
  findManifestEntry,
  findProfile,
  loadModelsConfig,
  TOKENIZER_FILE_NAMES,
  TOKENIZER_MANIFEST,
  tokenizerDirectory,
} from '../../src/index.js';
import type { TokenizerManifestEntry } from '../../src/index.js';
import { WORKSPACE_ROOT } from '../support.js';

// 토크나이저 매니페스트: 형식(고정 리비전, 해시), config/models.yaml 기본 chat 프로필과의 일관성 (drift 가드)

const VALID: TokenizerManifestEntry = {
  repo: 'example/tiny',
  revision: '0123456789abcdef0123456789abcdef01234567',
  gated: false,
  files: [{ name: 'tokenizer.json', sha256: 'a'.repeat(64), maxBytes: 1024 }],
};

describe('TOKENIZER_MANIFEST (실제 매니페스트)', () => {
  it('I3에서는 Qwen/Qwen3-8B 하나뿐이고 gated가 아니다', () => {
    expect(TOKENIZER_MANIFEST.map((entry) => entry.repo)).toEqual(['Qwen/Qwen3-8B']);
    expect(TOKENIZER_MANIFEST[0]?.gated).toBe(false);
  });

  it.each(TOKENIZER_MANIFEST.map((entry) => [entry.repo, entry] as const))('%s: 모든 항목이 형식 검증을 통과한다', (_repo, entry) => {
    expect(() => {
      assertValidManifestEntry(entry);
    }).not.toThrow();
  });

  it.each(TOKENIZER_MANIFEST.map((entry) => [entry.repo, entry] as const))('%s: 리비전은 브랜치 이름이 아닌 40자리 소문자 hex 커밋 해시다', (_repo, entry) => {
    expect(entry.revision).toMatch(/^[0-9a-f]{40}$/);
  });

  it.each(TOKENIZER_MANIFEST.map((entry) => [entry.repo, entry] as const))('%s: tokenizer.json과 tokenizer_config.json을 모두 담고 해시/크기 상한이 올바르다', (_repo, entry) => {
    expect(entry.files.map((file) => file.name).sort()).toEqual([...TOKENIZER_FILE_NAMES].sort());
    for (const file of entry.files) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(Number.isSafeInteger(file.maxBytes)).toBe(true);
      expect(file.maxBytes).toBeGreaterThan(0);
      // 상한은 일반적인 토크나이저 파일에 충분하지만 무제한이 아니다 (64 MiB 이하)
      expect(file.maxBytes).toBeLessThanOrEqual(64 * 1024 * 1024);
    }
  });

  it('저장소 ID는 중복이 없다', () => {
    const repos = TOKENIZER_MANIFEST.map((entry) => entry.repo);
    expect(new Set(repos).size).toBe(repos.length);
  });

  it('config/models.yaml의 defaults.chat 프로필 토크나이저가 매니페스트에 있다 (make tokenizers 기본 대상)', async () => {
    const loaded = await loadModelsConfig(path.join(WORKSPACE_ROOT, 'config', 'models.yaml'));
    if (!loaded.ok) {
      throw new Error(loaded.error.message);
    }
    const profile = findProfile(loaded.value, loaded.value.defaults.chat);

    expect(profile?.kind).toBe('chat');
    if (profile?.kind !== 'chat') {
      throw new Error('default chat profile missing');
    }
    expect(findManifestEntry(TOKENIZER_MANIFEST, profile.tokenizer)).toBeDefined();
    expect(profile.tokenizer).toBe('Qwen/Qwen3-8B');
  });
});

describe('assertValidManifestEntry', () => {
  it('올바른 항목은 통과한다', () => {
    expect(() => {
      assertValidManifestEntry(VALID);
    }).not.toThrow();
  });

  it.each([
    ['repo에 슬래시가 없음', { repo: 'tiny' }],
    ['repo에 슬래시가 둘', { repo: 'a/b/c' }],
    ['repo에 경로 이탈', { repo: '../x' }],
    ['repo의 org가 ..', { repo: '../tiny' }],
    ['repo의 name이 ..', { repo: 'example/..' }],
    ['repo의 org가 .', { repo: './tiny' }],
    ['repo에 공백', { repo: 'ex ample/tiny' }],
    ['repo가 비어 있음', { repo: '' }],
    ['revision이 브랜치 이름', { revision: 'main' }],
    ['revision이 39자', { revision: '0123456789abcdef0123456789abcdef0123456' }],
    ['revision이 41자', { revision: '0123456789abcdef0123456789abcdef012345678' }],
    ['revision에 대문자', { revision: '0123456789ABCDEF0123456789abcdef01234567' }],
    ['revision에 hex가 아닌 문자', { revision: 'g123456789abcdef0123456789abcdef01234567' }],
  ])('%s이면 RangeError를 던진다', (_label, override) => {
    expect(() => {
      assertValidManifestEntry({ ...VALID, ...override });
    }).toThrow(RangeError);
  });

  it.each([
    ['sha256이 63자', 'a'.repeat(63), 1024],
    ['sha256에 대문자', 'A'.repeat(64), 1024],
    ['maxBytes가 0', 'a'.repeat(64), 0],
    ['maxBytes가 음수', 'a'.repeat(64), -1],
    ['maxBytes가 소수', 'a'.repeat(64), 1.5],
  ])('파일의 %s이면 RangeError를 던진다', (_label, sha256, maxBytes) => {
    expect(() => {
      assertValidManifestEntry({ ...VALID, files: [{ name: 'tokenizer.json', sha256, maxBytes }] });
    }).toThrow(RangeError);
  });
});

describe('tokenizerDirectory / findManifestEntry', () => {
  it('<cacheDir>/<org>__<name>/<revision>/ 형식이다', () => {
    expect(tokenizerDirectory('/cache/root', VALID)).toBe(path.join('/cache/root', 'example__tiny', VALID.revision));
  });

  it('검증에 실패하는 항목은 경로를 만들지 않는다', () => {
    expect(() => tokenizerDirectory('/cache/root', { ...VALID, repo: '../escape' })).toThrow(RangeError);
  });

  it('저장소 ID로 항목을 찾고 없으면 undefined다', () => {
    expect(findManifestEntry([VALID], 'example/tiny')).toBe(VALID);
    expect(findManifestEntry([VALID], 'example/other')).toBeUndefined();
    expect(findManifestEntry([], 'example/tiny')).toBeUndefined();
  });
});
