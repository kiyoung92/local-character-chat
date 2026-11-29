import { createRoute } from '@tanstack/react-router';
import { SessionIdSchema } from '@lcc/shared';
import type { ReactNode } from 'react';

import { SessionPage } from '../features/sessions/SessionPage';
import { idParams } from './id-params';
import { rootRoute } from './root';

export const sessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'sessions/$id',
  params: idParams(SessionIdSchema),
  component: SessionRouteComponent,
});

function SessionRouteComponent(): ReactNode {
  const { id } = sessionRoute.useParams();
  return <SessionPage sessionId={id} />;
}
