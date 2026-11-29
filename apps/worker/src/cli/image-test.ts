import { defaultImageProfile, loadModelsConfig } from '@lcc/adapters';

import {
  buildImageTestCommand,
  isExecutable,
  runImageTestCommand,
  validatePrompt,
} from './image-test-command.js';
import { loadCliRuntime } from './runtime.js';

// make image-test PROMPT="...": models.yaml 이미지 프로필로 mflux를 한 번 실행해 data/tmp/에 PNG를 만든다.
// 첫 실행은 약 17GB 모델 다운로드와 약 8GB 메모리가 필요하다.

async function main(): Promise<number> {
  const runtime = loadCliRuntime(import.meta.dirname);
  if (!runtime.ok) {
    process.stderr.write(`image-test: ${runtime.error}\n`);
    return 1;
  }
  const { env, rawEnv } = runtime.value;

  const prompt = validatePrompt(rawEnv['PROMPT']);
  if (!prompt.ok) {
    process.stderr.write(`image-test: ${prompt.error}\n`);
    return 2;
  }

  const models = await loadModelsConfig(env.modelsConfigPath);
  if (!models.ok) {
    process.stderr.write(`image-test: ${models.error.message}\n`);
    return 1;
  }
  const profile = defaultImageProfile(models.value);
  if (profile === undefined) {
    process.stderr.write('image-test: no default image profile in config/models.yaml\n');
    return 1;
  }

  const command = buildImageTestCommand({
    profile,
    workspaceRoot: env.workspaceRoot,
    blobRoot: env.blobRoot,
    prompt: prompt.value,
    now: new Date(),
  });
  if (!(await isExecutable(command.executable))) {
    process.stderr.write(
      `image-test: ${profile.executable} not found or not executable; run make setup (without SKIP_IMAGE_GEN=1)\n`,
    );
    return 1;
  }

  process.stdout.write(`image-test: running ${profile.id} (timeout ${String(command.timeoutMs)}ms)\n`);
  const result = await runImageTestCommand(command);
  if (result.timedOut) {
    process.stderr.write('image-test: generation timed out\n');
  } else if (result.exitCode === 0) {
    process.stdout.write(`image-test: wrote ${command.outputPath}\n`);
  }
  return result.exitCode;
}

process.exitCode = await main();
