import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

import { installDialogPolyfill } from './dialog-polyfill';

// jsdom에 없는 <dialog> showModal/close를 채운다 (이미 있으면 그대로 둔다)
installDialogPolyfill();

// vitest globals가 꺼져 있어 RTL이 afterEach를 자동 등록하지 못한다. 매 테스트 뒤에 DOM을 정리한다.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
