import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import path from 'node:path';

import type { TokenCounter } from '@lcc/core';
import { err, ok } from '@lcc/shared';
import type { Result } from '@lcc/shared';
import { z } from 'zod';

import { createIdsLengthEncoder } from './hf-tokenizers-bridge.js';
import type { TokenizerFileName, TokenizerFileSpec, TokenizerManifestEntry } from './manifest.js';

// 로컬 토크나이저 파일(`make tokenizers`가 받은 것)로 TokenCounter를 만든다. 네트워크는 쓰지 않는다.
// 파일마다 크기 상한과 sha256을 검증한 뒤 JSON으로 파싱한다.

export type HfTokenCounterLoadErrorKind = 'missing' | 'checksum_mismatch' | 'invalid';

export interface HfTokenCounterLoadError {
  readonly kind: HfTokenCounterLoadErrorKind;
  // 파일 이름 수준의 설명 (파일 내용이나 절대 경로는 담지 않는다)
  readonly message: string;
}

// tokenizer.json은 최소한 model 객체를 가져야 한다. 나머지 구조 검증은 라이브러리 생성자에 맡긴다.
const TokenizerJsonSchema = z.looseObject({ model: z.looseObject({}) });
const TokenizerConfigSchema = z.looseObject({});

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined;
  }
  return typeof error.code === 'string' ? error.code : undefined;
}

type FileReadResult = Result<Buffer, HfTokenCounterLoadError>;

// 크기 상한을 먼저 확인하고(상한을 넘는 파일은 읽지 않는다) 내용을 읽는다
async function readVerifiedFile(dir: string, spec: TokenizerFileSpec): Promise<FileReadResult> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path.join(dir, spec.name), 'r');
  } catch (error: unknown) {
    const code = errorCode(error);
    return err({
      kind: code === 'ENOENT' ? 'missing' : 'invalid',
      message: `${spec.name}: cannot open (${code ?? 'unknown error'})`,
    });
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > spec.maxBytes) {
      return err({ kind: 'invalid', message: `${spec.name}: not a regular file or larger than ${String(spec.maxBytes)} bytes` });
    }
    const content = await handle.readFile();
    const digest = createHash('sha256').update(content).digest('hex');
    if (digest !== spec.sha256) {
      return err({ kind: 'checksum_mismatch', message: `${spec.name}: sha256 does not match the manifest` });
    }
    return ok(content);
  } finally {
    await handle.close();
  }
}

function parseJsonObject<TSchema extends z.ZodType<object>>(
  name: TokenizerFileName,
  content: Buffer,
  schema: TSchema,
): Result<z.output<TSchema>, HfTokenCounterLoadError> {
  let document: unknown;
  try {
    document = JSON.parse(content.toString('utf8'));
  } catch {
    return err({ kind: 'invalid', message: `${name}: invalid JSON` });
  }
  const parsed = schema.safeParse(document);
  if (!parsed.success) {
    return err({ kind: 'invalid', message: `${name}: unexpected structure` });
  }
  return ok(parsed.data);
}

function fileSpec(entry: TokenizerManifestEntry, name: TokenizerFileName): Result<TokenizerFileSpec, HfTokenCounterLoadError> {
  const spec = entry.files.find((file) => file.name === name);
  return spec === undefined ? err({ kind: 'invalid', message: `manifest has no ${name} entry` }) : ok(spec);
}

// dir = tokenizerDirectory(cacheDir, entry). 반환된 count는 특수 토큰 없이 인코딩한 토큰 수다.
export async function loadHfTokenCounter(
  dir: string,
  entry: TokenizerManifestEntry,
): Promise<Result<TokenCounter, HfTokenCounterLoadError>> {
  const tokenizerSpec = fileSpec(entry, 'tokenizer.json');
  if (!tokenizerSpec.ok) {
    return tokenizerSpec;
  }
  const configSpec = fileSpec(entry, 'tokenizer_config.json');
  if (!configSpec.ok) {
    return configSpec;
  }
  const [tokenizerFile, configFile] = await Promise.all([
    readVerifiedFile(dir, tokenizerSpec.value),
    readVerifiedFile(dir, configSpec.value),
  ]);
  if (!tokenizerFile.ok) {
    return tokenizerFile;
  }
  if (!configFile.ok) {
    return configFile;
  }
  const tokenizerJson = parseJsonObject('tokenizer.json', tokenizerFile.value, TokenizerJsonSchema);
  if (!tokenizerJson.ok) {
    return tokenizerJson;
  }
  const tokenizerConfig = parseJsonObject('tokenizer_config.json', configFile.value, TokenizerConfigSchema);
  if (!tokenizerConfig.ok) {
    return tokenizerConfig;
  }
  try {
    const encode = createIdsLengthEncoder(tokenizerJson.value, tokenizerConfig.value);
    // 생성 직후 한 번 인코딩해 지원하지 않는 구성(정규식 등)을 부팅 시점에 드러낸다
    encode('example');
    return ok({ modelId: entry.repo, count: (text) => (text === '' ? 0 : encode(text)) });
  } catch (error: unknown) {
    return err({
      kind: 'invalid',
      message: `tokenizer construction failed (${error instanceof Error ? error.name : 'unknown error'})`,
    });
  }
}
