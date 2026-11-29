import { fileURLToPath } from 'node:url';

import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

import { integrationTestSettings, workspaceAliases } from '../../vitest.shared.js';

export default defineConfig({
  // SWC가 데코레이터와 메타데이터를 변환한다. Vite 8 기본 TS 변환(oxc)은 끈다.
  oxc: false,
  plugins: [
    swc.vite({
      // 루트에서 실행해도 이 앱의 tsconfig(experimentalDecorators, emitDecoratorMetadata)를 쓴다
      tsconfigFile: fileURLToPath(new URL('./tsconfig.json', import.meta.url)),
    }),
  ],
  resolve: { alias: [...workspaceAliases] },
  test: {
    name: 'api',
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/setup.ts'],
    ...integrationTestSettings,
  },
});
