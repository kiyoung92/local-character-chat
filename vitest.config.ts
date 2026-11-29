import { defineConfig } from 'vitest/config';

// 각 패키지의 vitest.config.ts가 하나의 프로젝트가 된다
export default defineConfig({
  test: {
    projects: ['packages/*', 'apps/*'],
  },
});
