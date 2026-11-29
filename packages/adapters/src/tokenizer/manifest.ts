import path from 'node:path';

// 토크나이저 매니페스트: `make tokenizers`가 내려받는 파일과 고정 리비전, 무결성 값.
// 파일은 커밋하지 않는다 (일부 모델 라이선스는 재배포를 금지한다). 런타임은 이 값으로 로컬 파일만 검증해 읽는다.
// 리비전은 브랜치 이름이 아닌 커밋 해시(40자리 hex)로 고정해, 같은 리비전이면 항상 같은 바이트를 받게 한다.

export const TOKENIZER_FILE_NAMES = ['tokenizer.json', 'tokenizer_config.json'] as const;
export type TokenizerFileName = (typeof TOKENIZER_FILE_NAMES)[number];

export interface TokenizerFileSpec {
  readonly name: TokenizerFileName;
  // 소문자 64자리 hex
  readonly sha256: string;
  // 이 크기를 넘으면 내려받기/로딩을 중단한다 (실제 크기보다 넉넉한 상한)
  readonly maxBytes: number;
}

export interface TokenizerManifestEntry {
  // Hugging Face Hub 저장소 ID (config/models.yaml 프로필의 tokenizer 값과 같다)
  readonly repo: string;
  readonly revision: string;
  // 접근 승인이 필요한 저장소 (HF_TOKEN 필요)
  readonly gated: boolean;
  readonly files: readonly TokenizerFileSpec[];
}

// I3에서는 기본 chat 프로필(qwen3-8b)의 토크나이저만 둔다.
// Qwen/Qwen3-8B (Apache-2.0, 비 gated) main 브랜치의 커밋. 파일 크기: tokenizer.json 11,422,654 B, tokenizer_config.json 9,732 B.
export const TOKENIZER_MANIFEST: readonly TokenizerManifestEntry[] = [
  {
    repo: 'Qwen/Qwen3-8B',
    revision: 'b968826d9c46dd6066d109eabc6255188de91218',
    gated: false,
    files: [
      {
        name: 'tokenizer.json',
        sha256: 'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4',
        maxBytes: 16 * 1024 * 1024,
      },
      {
        name: 'tokenizer_config.json',
        sha256: 'd5d09f07b48c3086c508b30d1c9114bd1189145b74e982a265350c923acd8101',
        maxBytes: 256 * 1024,
      },
    ],
  },
];

const REPO_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const REVISION_PATTERN = /^[0-9a-f]{40}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

// 경로/URL에 들어가는 값을 검증한다 ('.', '..' 세그먼트로 캐시 디렉터리를 벗어나지 못하게 한다)
export function assertValidManifestEntry(entry: TokenizerManifestEntry): void {
  const segments = entry.repo.split('/');
  if (!REPO_PATTERN.test(entry.repo) || segments.some((segment) => segment === '.' || segment === '..')) {
    throw new RangeError('tokenizer manifest: invalid repo id');
  }
  if (!REVISION_PATTERN.test(entry.revision)) {
    throw new RangeError(`tokenizer manifest: ${entry.repo} revision must be a 40-character commit hash`);
  }
  for (const file of entry.files) {
    if (!SHA256_PATTERN.test(file.sha256) || !Number.isSafeInteger(file.maxBytes) || file.maxBytes <= 0) {
      throw new RangeError(`tokenizer manifest: ${entry.repo} ${file.name} has an invalid sha256 or maxBytes`);
    }
  }
}

export function findManifestEntry(
  manifest: readonly TokenizerManifestEntry[],
  repo: string,
): TokenizerManifestEntry | undefined {
  return manifest.find((entry) => entry.repo === repo);
}

// <cacheDir>/<org>__<name>/<revision>/
export function tokenizerDirectory(cacheDir: string, entry: TokenizerManifestEntry): string {
  assertValidManifestEntry(entry);
  return path.join(cacheDir, entry.repo.replace('/', '__'), entry.revision);
}
