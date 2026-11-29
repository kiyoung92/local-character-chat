import { defineConfig } from 'vitest/config';

import { workspaceAliases } from '../../vitest.shared.js';

export default defineConfig({
  resolve: { alias: [...workspaceAliases] },
  test: {
    name: 'shared',
    include: ['test/**/*.test.ts'],
    // 타입 테스트(expectTypeOf, @ts-expect-error)는 tsc로 검사한다
    typecheck: {
      enabled: true,
      include: ['test/**/*.test-d.ts'],
      tsconfig: './tsconfig.json',
    },
  },
});
