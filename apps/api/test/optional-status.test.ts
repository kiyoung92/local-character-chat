import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ImageGeneratorStatus } from '../src/health/probes/image-generator.status.js';
import { RerankerStatus } from '../src/health/probes/reranker.status.js';
import { buildEnv, loadRealModels } from './support.js';

const tempDirs: string[] = [];

async function makeWorkspace(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lcc-api-status-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('RerankerStatus', () => {
  it('noop이면 disabled이고 detail이 없다', async () => {
    const status = new RerankerStatus(buildEnv({ RERANKER: 'noop' }));
    expect(await status.check()).toEqual({ status: 'disabled', provider: 'noop' });
  });

  it('onnx/http이면 disabled이면서 M6 전까지 구현되지 않았다고 안내한다', async () => {
    for (const provider of ['onnx', 'http']) {
      const status = new RerankerStatus(buildEnv({ RERANKER: provider }));
      expect(await status.check()).toEqual({ status: 'disabled', provider, detail: 'not implemented until M6' });
    }
  });

  it('M0에서는 어떤 설정이어도 up이 되지 않는다', async () => {
    for (const provider of ['noop', 'onnx', 'http']) {
      const result = await new RerankerStatus(buildEnv({ RERANKER: provider })).check();
      expect(result.status).toBe('disabled');
    }
  });
});

describe('ImageGeneratorStatus', () => {
  const RELATIVE_EXECUTABLE = 'tools/image-gen/.venv/bin/mflux-generate-flux2';

  async function createExecutable(workspace: string, mode: number): Promise<void> {
    const file = path.join(workspace, RELATIVE_EXECUTABLE);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '#!/bin/sh\nexit 0\n');
    await chmod(file, mode);
  }

  it('실행 파일이 없으면 not-installed이고 make setup을 안내하며 상대 경로만 노출한다', async () => {
    const workspace = await makeWorkspace();
    const status = new ImageGeneratorStatus(buildEnv({}, workspace), await loadRealModels());

    const result = await status.check();

    expect(result).toEqual({
      status: 'not-installed',
      provider: 'mflux',
      detail: `${RELATIVE_EXECUTABLE} not found; run make setup`,
    });
    expect(JSON.stringify(result)).not.toContain(workspace);
  });

  it('실행 파일이 있으면 disabled이며 M5.5 안내와 상대 경로를 담는다', async () => {
    const workspace = await makeWorkspace();
    await createExecutable(workspace, 0o755);
    const status = new ImageGeneratorStatus(buildEnv({}, workspace), await loadRealModels());

    const result = await status.check();

    expect(result).toEqual({
      status: 'disabled',
      provider: 'mflux',
      detail: `${RELATIVE_EXECUTABLE} found; image generation is available from M5.5`,
    });
    expect(JSON.stringify(result)).not.toContain(workspace);
  });

  it('실행 권한이 없는 파일은 not-installed로 본다', async () => {
    const workspace = await makeWorkspace();
    await createExecutable(workspace, 0o644);
    const status = new ImageGeneratorStatus(buildEnv({}, workspace), await loadRealModels());

    expect((await status.check()).status).toBe('not-installed');
  });
});
