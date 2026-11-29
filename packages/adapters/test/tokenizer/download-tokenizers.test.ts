import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { downloadTokenizers, HF_HUB_ORIGIN, tokenizerDirectory } from '../../src/index.js';
import type { TokenizerManifestEntry } from '../../src/index.js';
import { makeTempDir, registerTempDirCleanup } from '../support.js';
import { sha256Of } from './tiny-fixture.js';

registerTempDirCleanup();

// 토크나이저 다운로더 (T5): 가짜 fetch로 고정 URL, sha256 검증, 원자적 rename, 멱등, maxBytes, gated/토큰 처리, 토큰 비노출

const REVISION = 'fedcba9876543210fedcba9876543210fedcba98';
const TOKEN = 'example-hf-token-do-not-log';

const FILES = {
  'tokenizer.json': '{"example":"tokenizer body"}',
  'tokenizer_config.json': '{"example":"config body"}',
} as const;

function makeEntry(overrides: Partial<TokenizerManifestEntry> = {}): TokenizerManifestEntry {
  return {
    repo: 'example/downloadable',
    revision: REVISION,
    gated: false,
    files: [
      { name: 'tokenizer.json', sha256: sha256Of(FILES['tokenizer.json']), maxBytes: 1024 },
      { name: 'tokenizer_config.json', sha256: sha256Of(FILES['tokenizer_config.json']), maxBytes: 1024 },
    ],
    ...overrides,
  };
}

interface RecordedRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly redirect: string | undefined;
  readonly signal: AbortSignal | undefined;
}

// URL 끝의 파일 이름으로 본문을 고르는 가짜 fetch. 요청을 기록한다.
function fakeFetch(respond?: (fileName: string, url: URL) => Response | Promise<Response>) {
  const requests: RecordedRequest[] = [];
  const impl = vi.fn((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(init?.headers ?? {})) {
      headers[key.toLowerCase()] = String(value);
    }
    requests.push({ url: url.href, headers, redirect: init?.redirect, signal: init?.signal ?? undefined });
    const fileName = path.posix.basename(url.pathname);
    const defaultResponse = (): Response => {
      const body = fileName === 'tokenizer.json' || fileName === 'tokenizer_config.json' ? FILES[fileName] : undefined;
      return body === undefined ? new Response('not found', { status: 404 }) : new Response(body);
    };
    return Promise.resolve(respond === undefined ? defaultResponse() : respond(fileName, url));
  });
  return { fetch: impl, requests, impl };
}

async function run(
  options: { readonly entries?: readonly TokenizerManifestEntry[]; readonly cacheDir?: string; readonly hfToken?: string; readonly timeoutMs?: number },
  fetchImpl: typeof globalThis.fetch,
) {
  const cacheDir = options.cacheDir ?? (await makeTempDir());
  const logs: string[] = [];
  const outcomes = await downloadTokenizers({
    entries: options.entries ?? [makeEntry()],
    cacheDir,
    hfToken: options.hfToken,
    fetch: fetchImpl,
    log: (line) => logs.push(line),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });
  return { cacheDir, logs, outcomes };
}

async function filesIn(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return [];
  }
}

describe('downloadTokenizers: 성공 경로', () => {
  it('고정 호스트/저장소/커밋 해시 URL로 파일마다 한 번씩 요청한다', async () => {
    const { fetch, requests } = fakeFetch();

    await run({}, fetch);

    expect(HF_HUB_ORIGIN).toBe('https://huggingface.co');
    expect(requests.map((request) => request.url)).toEqual([
      `https://huggingface.co/example/downloadable/resolve/${REVISION}/tokenizer.json`,
      `https://huggingface.co/example/downloadable/resolve/${REVISION}/tokenizer_config.json`,
    ]);
    for (const request of requests) {
      expect(request.redirect).toBe('follow');
      expect(new URL(request.url).search).toBe('');
    }
  });

  it('요청마다 타임아웃 AbortSignal이 붙는다', async () => {
    const { fetch, requests } = fakeFetch();

    await run({}, fetch);

    expect(requests.every((request) => request.signal instanceof AbortSignal && !request.signal.aborted)).toBe(true);
  });

  it('내용을 검증한 뒤 <cacheDir>/<org>__<name>/<revision>/ 아래에 저장하고 임시 파일을 남기지 않는다', async () => {
    const { fetch } = fakeFetch();

    const { cacheDir, outcomes, logs } = await run({}, fetch);

    const dir = tokenizerDirectory(cacheDir, makeEntry());
    expect(dir).toBe(path.join(cacheDir, 'example__downloadable', REVISION));
    expect(await filesIn(dir)).toEqual(['tokenizer.json', 'tokenizer_config.json']);
    expect(await readFile(path.join(dir, 'tokenizer.json'), 'utf8')).toBe(FILES['tokenizer.json']);
    expect(await readFile(path.join(dir, 'tokenizer_config.json'), 'utf8')).toBe(FILES['tokenizer_config.json']);
    expect(outcomes).toEqual([{ repo: 'example/downloadable', status: 'downloaded' }]);
    expect(logs.some((line) => line.includes('sha256 verified'))).toBe(true);
  });

  it('다운로드 중에는 최종 파일 없이 .partial-<pid> 임시 파일에만 쓰고 검증 뒤 rename한다 (원자적)', async () => {
    const cacheDir = await makeTempDir();
    const dir = tokenizerDirectory(cacheDir, makeEntry());
    const observed: { readonly midFiles: string[] }[] = [];
    const { fetch } = fakeFetch((fileName) => {
      if (fileName !== 'tokenizer.json') {
        return new Response(FILES['tokenizer_config.json']);
      }
      const bytes = new TextEncoder().encode(FILES['tokenizer.json']);
      let sent = false;
      return new Response(
        new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (!sent) {
              sent = true;
              controller.enqueue(bytes.slice(0, 5));
              return;
            }
            // 첫 청크가 쓰인 뒤 두 번째 청크 직전의 디렉터리 상태를 기록한다
            await new Promise<void>((resolve) => setTimeout(resolve, 20));
            observed.push({ midFiles: await filesIn(dir) });
            controller.enqueue(bytes.slice(5));
            controller.close();
          },
        }),
      );
    });

    await run({ cacheDir }, fetch);

    expect(observed).toHaveLength(1);
    expect(observed[0]?.midFiles).toEqual([`.tokenizer.json.partial-${String(process.pid)}`]);
    expect(await filesIn(dir)).toEqual(['tokenizer.json', 'tokenizer_config.json']);
  });

  it('멱등: 이미 있고 해시가 맞으면 다시 요청하지 않는다 (up_to_date)', async () => {
    const cacheDir = await makeTempDir();
    const first = fakeFetch();
    await run({ cacheDir }, first.fetch);
    const second = fakeFetch();

    const { outcomes, logs } = await run({ cacheDir }, second.fetch);

    expect(second.impl).not.toHaveBeenCalled();
    expect(outcomes).toEqual([{ repo: 'example/downloadable', status: 'up_to_date' }]);
    expect(logs.filter((line) => line.includes('up to date'))).toHaveLength(2);
  });

  it('일부만 있으면 없는/해시가 틀린 파일만 다시 받는다', async () => {
    const cacheDir = await makeTempDir();
    const dir = tokenizerDirectory(cacheDir, makeEntry());
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'tokenizer.json'), FILES['tokenizer.json']);
    await writeFile(path.join(dir, 'tokenizer_config.json'), 'corrupted');
    const { fetch, requests } = fakeFetch();

    const { outcomes } = await run({ cacheDir }, fetch);

    expect(requests.map((request) => path.posix.basename(new URL(request.url).pathname))).toEqual(['tokenizer_config.json']);
    expect(await readFile(path.join(dir, 'tokenizer_config.json'), 'utf8')).toBe(FILES['tokenizer_config.json']);
    expect(outcomes[0]?.status).toBe('downloaded');
  });

  it('여러 항목을 순서대로 처리하고 한 항목의 실패가 다음 항목을 막지 않는다', async () => {
    const good = makeEntry({ repo: 'example/good' });
    const bad = makeEntry({ repo: 'example/bad' });
    const { fetch } = fakeFetch((fileName, url) =>
      url.pathname.startsWith('/example/bad/') ? new Response('nope', { status: 500 }) : new Response(fileName === 'tokenizer.json' ? FILES['tokenizer.json'] : FILES['tokenizer_config.json']),
    );

    const { outcomes } = await run({ entries: [bad, good] }, fetch);

    expect(outcomes.map((outcome) => [outcome.repo, outcome.status])).toEqual([
      ['example/bad', 'failed'],
      ['example/good', 'downloaded'],
    ]);
  });
});

describe('downloadTokenizers: 검증과 실패', () => {
  it('sha256이 다르면 failed이고 최종 파일도 임시 파일도 남기지 않는다', async () => {
    const { fetch } = fakeFetch(() => new Response('tampered content'));

    const { cacheDir, outcomes, logs } = await run({}, fetch);

    expect(outcomes[0]).toMatchObject({ repo: 'example/downloadable', status: 'failed', reason: 'tokenizer.json: sha256 does not match the manifest' });
    expect(await filesIn(tokenizerDirectory(cacheDir, makeEntry()))).toEqual([]);
    expect(logs.join('\n')).not.toContain('tampered content');
  });

  it('해시가 틀린 기존 파일은 잘못된 다운로드로 덮어쓰지 않는다 (rename 전에 실패)', async () => {
    const cacheDir = await makeTempDir();
    const dir = tokenizerDirectory(cacheDir, makeEntry());
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'tokenizer.json'), 'previous content');
    const { fetch } = fakeFetch(() => new Response('tampered content'));

    const { outcomes } = await run({ cacheDir }, fetch);

    expect(outcomes[0]?.status).toBe('failed');
    expect(await readFile(path.join(dir, 'tokenizer.json'), 'utf8')).toBe('previous content');
    expect(await filesIn(dir)).toEqual(['tokenizer.json']);
  });

  it('Content-Length가 maxBytes를 넘으면 본문을 읽지 않고 실패한다', async () => {
    const { fetch } = fakeFetch(() => new Response(FILES['tokenizer.json'], { headers: { 'content-length': '999999' } }));

    const { cacheDir, outcomes } = await run({}, fetch);

    expect(outcomes[0]).toMatchObject({ status: 'failed', reason: 'tokenizer.json: larger than 1024 bytes' });
    expect(await filesIn(tokenizerDirectory(cacheDir, makeEntry()))).toEqual([]);
  });

  it('Content-Length 없이 스트림이 maxBytes를 넘으면 중단하고 임시 파일을 지운다', async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              controller.enqueue(new Uint8Array(400));
            },
          }),
        ),
    );

    const { cacheDir, outcomes } = await run({}, fetch);

    expect(outcomes[0]).toMatchObject({ status: 'failed', reason: 'tokenizer.json: larger than 1024 bytes' });
    expect(await filesIn(tokenizerDirectory(cacheDir, makeEntry()))).toEqual([]);
  });

  it('스트림이 중간에 실패해도 임시 파일을 지우고 failed로 보고한다', async () => {
    const { fetch } = fakeFetch(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2, 3]));
            },
            pull() {
              throw new TypeError('connection reset');
            },
          }),
        ),
    );

    const { cacheDir, outcomes } = await run({}, fetch);

    expect(outcomes[0]?.status).toBe('failed');
    expect(await filesIn(tokenizerDirectory(cacheDir, makeEntry()))).toEqual([]);
  });

  it('HTTP 오류 상태는 failed이고 상태 코드만 사유에 남긴다', async () => {
    const { fetch } = fakeFetch(() => new Response('secret body <html>', { status: 404 }));

    const { outcomes, logs } = await run({}, fetch);

    expect(outcomes[0]).toMatchObject({ status: 'failed', reason: 'tokenizer.json: HTTP 404' });
    expect(logs.join('\n')).not.toContain('secret body');
  });

  it('본문이 없는 응답은 failed이다', async () => {
    const { fetch } = fakeFetch(() => new Response(null, { status: 200 }));

    const { outcomes } = await run({}, fetch);

    expect(outcomes[0]).toMatchObject({ status: 'failed', reason: 'tokenizer.json: empty response body' });
  });

  it('fetch가 URL을 담은 오류를 던져도 오류 이름만 남기고 URL/토큰을 출력하지 않는다', async () => {
    const entry = makeEntry({ gated: true });
    const fetchImpl = vi.fn((input: string | URL | Request): Promise<Response> => {
      const target = input instanceof Request ? input.url : input.toString();
      throw new TypeError(`fetch failed for ${target} with Bearer ${TOKEN}`);
    });

    const { outcomes, logs } = await run({ entries: [entry], hfToken: TOKEN }, fetchImpl);

    expect(outcomes[0]).toMatchObject({ status: 'failed', reason: 'tokenizer.json: TypeError' });
    const everything = JSON.stringify({ outcomes, logs });
    expect(everything).not.toContain(TOKEN);
    expect(everything).not.toContain('huggingface.co');
  });

  it('타임아웃이 지나면 요청을 중단하고 failed (TimeoutError)', async () => {
    const fetchImpl = vi.fn(
      (_input: string | URL | Request, init?: RequestInit): Promise<Response> =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error('aborted'));
          });
        }),
    );

    const { outcomes } = await run({ timeoutMs: 30 }, fetchImpl);

    expect(outcomes[0]).toMatchObject({ status: 'failed', reason: 'tokenizer.json: TimeoutError' });
  });

  it('첫 파일이 실패하면 나머지 파일은 요청하지 않는다', async () => {
    const { fetch, requests } = fakeFetch(() => new Response('x', { status: 503 }));

    await run({}, fetch);

    expect(requests).toHaveLength(1);
  });
});

describe('downloadTokenizers: gated 저장소와 토큰', () => {
  it('gated인데 토큰이 없으면 요청 없이 건너뛴다 (skipped_gated)', async () => {
    const { fetch, impl } = fakeFetch();

    const { outcomes, logs, cacheDir } = await run({ entries: [makeEntry({ gated: true })] }, fetch);

    expect(impl).not.toHaveBeenCalled();
    expect(outcomes[0]).toMatchObject({ repo: 'example/downloadable', status: 'skipped_gated' });
    expect(logs.join('\n')).toContain('HF_TOKEN');
    expect(await filesIn(cacheDir)).toEqual([]);
  });

  it('gated + 토큰이면 Authorization Bearer 헤더를 보낸다', async () => {
    const { fetch, requests } = fakeFetch();

    const { outcomes } = await run({ entries: [makeEntry({ gated: true })], hfToken: TOKEN }, fetch);

    expect(outcomes[0]?.status).toBe('downloaded');
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.headers['authorization']).toBe(`Bearer ${TOKEN}`);
    }
  });

  it('gated가 아니면 토큰이 있어도 Authorization 헤더를 보내지 않는다', async () => {
    const { fetch, requests } = fakeFetch();

    await run({ entries: [makeEntry({ gated: false })], hfToken: TOKEN }, fetch);

    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.headers).not.toHaveProperty('authorization');
      expect(JSON.stringify(request)).not.toContain(TOKEN);
    }
  });

  it('토큰 값은 성공/실패/건너뜀 어느 경로의 로그와 결과에도 나오지 않는다', async () => {
    const success = fakeFetch();
    const failing = fakeFetch(() => new Response('x', { status: 401 }));
    const mismatch = fakeFetch(() => new Response('different'));

    const results = [
      await run({ entries: [makeEntry({ gated: true })], hfToken: TOKEN }, success.fetch),
      await run({ entries: [makeEntry({ gated: true })], hfToken: TOKEN }, failing.fetch),
      await run({ entries: [makeEntry({ gated: true })], hfToken: TOKEN }, mismatch.fetch),
      await run({ entries: [makeEntry({ gated: true })] }, success.fetch),
    ];

    for (const result of results) {
      expect(JSON.stringify({ outcomes: result.outcomes, logs: result.logs })).not.toContain(TOKEN);
    }
    // 토큰이 다른 저장소(ungated) 요청의 URL에도 섞이지 않는다
    for (const request of [...success.requests, ...failing.requests, ...mismatch.requests]) {
      expect(request.url).not.toContain(TOKEN);
    }
  });
});

describe('downloadTokenizers: 매니페스트 검증', () => {
  it.each([
    ['경로 이탈 repo', { repo: '../evil/x' }],
    ['슬래시가 둘인 repo', { repo: 'a/b/c' }],
    ['점 세그먼트 repo', { repo: './..' }],
    ['짧은 리비전', { revision: 'main' }],
    ['대문자 리비전', { revision: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01' }],
  ])('%s 항목은 요청 전에 거부한다', async (_label, override) => {
    const { fetch, impl } = fakeFetch();

    await expect(run({ entries: [makeEntry(override)] }, fetch)).rejects.toThrow(RangeError);
    expect(impl).not.toHaveBeenCalled();
  });
});
