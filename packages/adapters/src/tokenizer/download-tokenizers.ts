import { createHash } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { tokenizerDirectory } from './manifest.js';
import type { TokenizerFileSpec, TokenizerManifestEntry } from './manifest.js';

// `make tokenizers`: 매니페스트의 고정 리비전 토크나이저 파일을 내려받아 sha256을 검증한다 (설정 단계 전용).
// - 요청 호스트는 huggingface.co로 고정하고, 저장소/리비전/파일 이름은 매니페스트 검증을 거친 값만 쓴다.
// - 이미 있고 해시가 맞는 파일은 건너뛴다 (멱등).
// - 임시 파일(.<이름>.partial-<pid>)에 쓰며 크기 상한과 해시를 확인한 뒤에만 rename한다. 실패하면 임시 파일을 지운다.
// - HF_TOKEN은 gated 저장소 요청의 Authorization 헤더에만 넣는다. 토큰/헤더/쿼리 문자열은 출력하지 않는다.

export const HF_HUB_ORIGIN = 'https://huggingface.co';
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000;

export type DownloadStatus = 'downloaded' | 'up_to_date' | 'skipped_gated' | 'failed';

export interface TokenizerDownloadOutcome {
  readonly repo: string;
  readonly status: DownloadStatus;
  // 실패/건너뜀 사유 (비밀 값 미포함)
  readonly reason?: string;
}

export interface DownloadTokenizersOptions {
  readonly entries: readonly TokenizerManifestEntry[];
  // 절대 경로
  readonly cacheDir: string;
  readonly hfToken?: string | undefined;
  readonly fetch: typeof globalThis.fetch;
  // 사람이 읽는 진행 상황 한 줄
  readonly log: (line: string) => void;
  readonly timeoutMs?: number;
}

class DownloadError extends Error {
  override readonly name = 'DownloadError';
}

async function fileSha256(filePath: string): Promise<string | undefined> {
  try {
    const content = await readFile(filePath);
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return undefined;
  }
}

async function isUpToDate(filePath: string, spec: TokenizerFileSpec): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size > spec.maxBytes) {
      return false;
    }
  } catch {
    return false;
  }
  return (await fileSha256(filePath)) === spec.sha256;
}

function describeError(error: unknown): string {
  if (error instanceof DownloadError) {
    return error.message;
  }
  // fetch 오류 메시지에 URL이 섞일 수 있으므로 이름만 남긴다 (TimeoutError, TypeError 등)
  return error instanceof Error ? error.name : 'unknown error';
}

async function downloadFile(
  entry: TokenizerManifestEntry,
  spec: TokenizerFileSpec,
  target: string,
  options: DownloadTokenizersOptions,
): Promise<number> {
  const url = new URL(`/${entry.repo}/resolve/${entry.revision}/${spec.name}`, HF_HUB_ORIGIN);
  const headers: Record<string, string> = {};
  if (entry.gated && options.hfToken !== undefined) {
    headers['authorization'] = `Bearer ${options.hfToken}`;
  }
  const response = await options.fetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new DownloadError(`HTTP ${String(response.status)}`);
  }
  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > spec.maxBytes) {
    throw new DownloadError(`larger than ${String(spec.maxBytes)} bytes`);
  }
  if (response.body === null) {
    throw new DownloadError('empty response body');
  }

  const partial = path.join(path.dirname(target), `.${spec.name}.partial-${String(process.pid)}`);
  const hash = createHash('sha256');
  let size = 0;
  try {
    const handle = await open(partial, 'w', 0o644);
    try {
      // 본문 청크 타입이 any로 선언돼 있어 unknown으로 받아 Uint8Array인지 확인한다
      const reader = response.body.getReader();
      for (;;) {
        const next: { readonly done: boolean; readonly value?: unknown } = await reader.read();
        if (next.done) {
          break;
        }
        const chunk = next.value;
        if (!(chunk instanceof Uint8Array)) {
          await reader.cancel();
          throw new DownloadError('unexpected response chunk');
        }
        size += chunk.byteLength;
        if (size > spec.maxBytes) {
          await reader.cancel();
          throw new DownloadError(`larger than ${String(spec.maxBytes)} bytes`);
        }
        hash.update(chunk);
        await handle.write(chunk);
      }
    } finally {
      await handle.close();
    }
    if (hash.digest('hex') !== spec.sha256) {
      throw new DownloadError('sha256 does not match the manifest');
    }
    await rename(partial, target);
    return size;
  } catch (error: unknown) {
    await rm(partial, { force: true });
    throw error;
  }
}

async function downloadEntry(
  entry: TokenizerManifestEntry,
  options: DownloadTokenizersOptions,
): Promise<TokenizerDownloadOutcome> {
  if (entry.gated && options.hfToken === undefined) {
    const reason = 'gated repository; set HF_TOKEN (with granted access) to download';
    options.log(`${entry.repo}: skipped (${reason})`);
    return { repo: entry.repo, status: 'skipped_gated', reason };
  }
  const dir = tokenizerDirectory(options.cacheDir, entry);
  await mkdir(dir, { recursive: true });
  let downloaded = false;
  for (const spec of entry.files) {
    const target = path.join(dir, spec.name);
    if (await isUpToDate(target, spec)) {
      options.log(`${entry.repo} ${spec.name}: up to date`);
      continue;
    }
    try {
      const size = await downloadFile(entry, spec, target, options);
      downloaded = true;
      options.log(`${entry.repo} ${spec.name}: downloaded (${String(size)} bytes, sha256 verified)`);
    } catch (error: unknown) {
      const reason = `${spec.name}: ${describeError(error)}`;
      options.log(`${entry.repo} ${reason}`);
      return { repo: entry.repo, status: 'failed', reason };
    }
  }
  return { repo: entry.repo, status: downloaded ? 'downloaded' : 'up_to_date' };
}

// 항목을 순서대로 처리한다 (한 항목의 실패가 다른 항목을 막지 않는다)
export async function downloadTokenizers(options: DownloadTokenizersOptions): Promise<readonly TokenizerDownloadOutcome[]> {
  const outcomes: TokenizerDownloadOutcome[] = [];
  for (const entry of options.entries) {
    outcomes.push(await downloadEntry(entry, options));
  }
  return outcomes;
}
