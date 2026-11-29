import { defineConfig } from 'vitest/config';

import { integrationTestSettings, workspaceAliases } from '../../vitest.shared.js';

export default defineConfig({
  resolve: { alias: [...workspaceAliases] },
  test: {
    name: 'adapters',
    include: ['test/**/*.test.ts'],
    // 통합 테스트(Kafka 컨테이너)가 있어 파일 단위 직렬 실행과 긴 타임아웃을 쓴다
    ...integrationTestSettings,
  },
});
