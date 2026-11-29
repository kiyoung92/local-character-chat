import { createHash } from 'node:crypto';
import { cp, readFile } from 'node:fs/promises';
import path from 'node:path';

import { tokenizerDirectory } from '../../src/index.js';
import type { TokenizerManifestEntry } from '../../src/index.js';

// 합성 토크나이저 픽스처 (example/tiny, WordLevel + WhitespaceSplit). 실제 모델 파일을 커밋하지 않는다.
// 어휘: [UNK]=0, [BOS]=1, hello=2, world=3, example=4, 안녕=5. 특수 토큰 포함 인코딩은 앞에 [BOS]가 붙는다.

export const FIXTURE_CACHE_DIR = path.resolve(import.meta.dirname, '..', 'fixtures', 'tokenizers');
export const TINY_REPO = 'example/tiny';
export const TINY_REVISION = '0123456789abcdef0123456789abcdef01234567';

function sha256(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

// 픽스처 파일의 실제 해시로 매니페스트 항목을 만든다 (해시를 하드코딩하지 않는다)
export async function tinyManifestEntry(overrides: Partial<TokenizerManifestEntry> = {}): Promise<TokenizerManifestEntry> {
  const dir = path.join(FIXTURE_CACHE_DIR, 'example__tiny', TINY_REVISION);
  const [tokenizer, config] = await Promise.all([readFile(path.join(dir, 'tokenizer.json')), readFile(path.join(dir, 'tokenizer_config.json'))]);
  return {
    repo: TINY_REPO,
    revision: TINY_REVISION,
    gated: false,
    files: [
      { name: 'tokenizer.json', sha256: sha256(tokenizer), maxBytes: 1024 * 1024 },
      { name: 'tokenizer_config.json', sha256: sha256(config), maxBytes: 64 * 1024 },
    ],
    ...overrides,
  };
}

export function tinyFixtureDir(entry: TokenizerManifestEntry): string {
  return tokenizerDirectory(FIXTURE_CACHE_DIR, entry);
}

// 픽스처를 임시 캐시 디렉터리로 복사한다 (파일을 망가뜨리는 테스트용). 항목 디렉터리 경로를 돌려준다.
export async function copyTinyFixture(cacheDir: string, entry: TokenizerManifestEntry): Promise<string> {
  const target = tokenizerDirectory(cacheDir, entry);
  await cp(tinyFixtureDir(entry), target, { recursive: true });
  return target;
}

export function sha256Of(content: Buffer | string): string {
  return sha256(typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
}
