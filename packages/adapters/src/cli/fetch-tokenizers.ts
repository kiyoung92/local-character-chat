import path from 'node:path';

import { parseTokenizerEnv } from '../config/env.js';
import { findWorkspaceRoot } from '../config/find-workspace-root.js';
import { loadRuntimeEnv } from '../config/load-env-file.js';
import { findProfile, loadModelsConfig } from '../config/models-config.js';
import { downloadTokenizers } from '../tokenizer/download-tokenizers.js';
import { findManifestEntry, TOKENIZER_MANIFEST } from '../tokenizer/manifest.js';
import type { TokenizerManifestEntry } from '../tokenizer/manifest.js';

// make tokenizers: 기본 chat 프로필(config/models.yaml defaults.chat)의 토크나이저 파일을 TOKENIZER_CACHE_DIR에 내려받는다.
// --all이면 매니페스트의 모든 항목을 받는다. 기본 항목이 실패하면 종료 코드 1이다.
// gated 저장소는 HF_TOKEN이 없으면 건너뛴다 (기본 항목이 아니면 실패로 보지 않는다). 토큰 값은 출력하지 않는다.

const USAGE = 'usage: tokenizers [--all]';

function write(line: string): void {
  process.stdout.write(`tokenizers: ${line}\n`);
}

function fail(message: string): number {
  process.stderr.write(`tokenizers: ${message}\n`);
  return 1;
}

async function main(argv: readonly string[]): Promise<number> {
  const unknown = argv.filter((arg) => arg !== '--all');
  if (unknown.length > 0) {
    return fail(USAGE);
  }
  const all = argv.includes('--all');

  const workspaceRoot = findWorkspaceRoot(import.meta.dirname);
  if (workspaceRoot === undefined) {
    return fail('cannot find the workspace root (pnpm-workspace.yaml)');
  }
  const rawEnv = loadRuntimeEnv(workspaceRoot);
  if (!rawEnv.ok) {
    return fail(rawEnv.error.message);
  }
  const env = parseTokenizerEnv(rawEnv.value, workspaceRoot);
  if (!env.ok) {
    return fail(env.error.message);
  }
  const models = await loadModelsConfig(env.value.modelsConfigPath);
  if (!models.ok) {
    return fail(models.error.message);
  }
  const profile = findProfile(models.value, models.value.defaults.chat);
  if (profile?.kind !== 'chat') {
    return fail('default chat profile is missing from config/models.yaml');
  }
  const defaultEntry = findManifestEntry(TOKENIZER_MANIFEST, profile.tokenizer);
  if (defaultEntry === undefined) {
    return fail(`default chat tokenizer ${profile.tokenizer} is not in the tokenizer manifest`);
  }
  const entries: readonly TokenizerManifestEntry[] = all ? TOKENIZER_MANIFEST : [defaultEntry];

  const relativeDir = path.relative(workspaceRoot, env.value.tokenizerCacheDir);
  write(`target directory ${relativeDir === '' ? '.' : relativeDir}`);
  try {
    const outcomes = await downloadTokenizers({
      entries,
      cacheDir: env.value.tokenizerCacheDir,
      hfToken: env.value.hfToken,
      fetch: globalThis.fetch,
      log: write,
    });
    let exitCode = 0;
    for (const outcome of outcomes) {
      const isDefault = outcome.repo === defaultEntry.repo;
      if (outcome.status === 'failed' || (outcome.status === 'skipped_gated' && isDefault)) {
        exitCode = 1;
      }
      write(`${outcome.repo}: ${outcome.status}${isDefault ? ' (default)' : ''}`);
    }
    return exitCode;
  } catch (error: unknown) {
    return fail(`failed (${error instanceof Error ? error.name : 'unknown error'})`);
  }
}

process.exitCode = await main(process.argv.slice(2));
