import { Outlet, createRootRouteWithContext } from '@tanstack/react-router';
import type { QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import { AppShell } from '../app/AppShell';
import { NotFoundPage } from '../features/not-found/NotFoundPage';

// 라우트 loader 등에서 쓸 공용 컨텍스트 (M1 이후 데이터 프리패치용)
export interface RouterContext {
  readonly queryClient: QueryClient;
}

function RootLayout(): ReactNode {
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

// 일치하는 라우트가 없거나 $id 검증에 실패하면 헤더를 유지한 채 404를 보여준다
export const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootLayout,
  notFoundComponent: NotFoundPage,
});
