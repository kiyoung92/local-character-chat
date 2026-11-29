import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// vitest globals가 꺼져 있어 RTL이 afterEach를 자동 등록하지 못한다. 매 테스트 뒤에 DOM을 정리한다.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
