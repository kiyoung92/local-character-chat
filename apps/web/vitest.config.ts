import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // web은 @lcc/shared만 의존하며, 테스트에서는 dist 대신 소스로 해석한다
    alias: [{ find: '@lcc/shared', replacement: fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)) }],
  },
  test: {
    name: 'web',
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
    // globals를 쓰지 않으므로 RTL의 자동 cleanup이 없다. setup에서 직접 등록한다.
    setupFiles: ['./test/setup.ts'],
  },
});
