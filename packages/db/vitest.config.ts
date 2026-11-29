import { defineConfig } from 'vitest/config';

import { integrationTestSettings, workspaceAliases } from '../../vitest.shared.js';

export default defineConfig({
  resolve: { alias: [...workspaceAliases] },
  test: {
    name: 'db',
    include: ['test/**/*.test.ts'],
    ...integrationTestSettings,
  },
});
