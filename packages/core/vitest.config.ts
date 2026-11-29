import { defineConfig } from 'vitest/config';

import { workspaceAliases } from '../../vitest.shared.js';

export default defineConfig({
  resolve: { alias: [...workspaceAliases] },
  test: {
    name: 'core',
    include: ['test/**/*.test.ts'],
    // 포트 인터페이스는 타입만 있으므로 타입 테스트(expectTypeOf)로 검증한다
    typecheck: {
      enabled: true,
      include: ['test/**/*.test-d.ts'],
      tsconfig: './tsconfig.json',
    },
  },
});
