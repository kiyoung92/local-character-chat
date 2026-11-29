import { createRouter } from '@tanstack/react-router';
import type { RouterHistory } from '@tanstack/react-router';
import type { QueryClient } from '@tanstack/react-query';

import { routeTree } from './routes/route-tree';

export interface CreateAppRouterOptions {
  readonly queryClient: QueryClient;
  // 테스트에서는 createMemoryHistory를 넘긴다. 생략하면 브라우저 히스토리를 쓴다.
  readonly history?: RouterHistory;
}

// 앱 라우터 생성. 테스트도 이 함수로 같은 라우트 트리를 만든다.
export function createAppRouter({ queryClient, history }: CreateAppRouterOptions) {
  return createRouter({
    routeTree,
    context: { queryClient },
    ...(history === undefined ? {} : { history }),
  });
}

export type AppRouter = ReturnType<typeof createAppRouter>;

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
