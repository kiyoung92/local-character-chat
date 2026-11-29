import { readFile } from 'node:fs/promises';

import { err, ok } from '@lcc/shared';
import type { Result } from '@lcc/shared';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

// YAML 설정 파일 로더: fs 읽기 -> YAML 파싱 -> zod 검증. 실패 메시지는 파일 경로와 필드 경로를 포함한다.

export type ConfigErrorKind = 'config_unreadable' | 'config_invalid_yaml' | 'config_invalid';

export interface ConfigError {
  readonly kind: ConfigErrorKind;
  readonly file: string;
  readonly message: string;
}

export async function loadYamlConfig<TSchema extends z.ZodType>(
  filePath: string,
  schema: TSchema,
): Promise<Result<z.output<TSchema>, ConfigError>> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'EIO';
    return err({ kind: 'config_unreadable', file: filePath, message: `${filePath}: cannot read file (${code})` });
  }

  let document: unknown;
  try {
    document = parseYaml(text, { prettyErrors: true });
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : 'unknown YAML error';
    return err({ kind: 'config_invalid_yaml', file: filePath, message: `${filePath}: invalid YAML: ${reason}` });
  }

  const parsed = schema.safeParse(document);
  if (!parsed.success) {
    return err({
      kind: 'config_invalid',
      file: filePath,
      message: `${filePath}: invalid configuration\n${z.prettifyError(parsed.error)}`,
    });
  }
  return ok(parsed.data);
}
