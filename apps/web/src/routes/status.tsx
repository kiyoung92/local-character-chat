import { createRoute } from '@tanstack/react-router';

import { StatusPage } from '../features/status/StatusPage';
import { rootRoute } from './root';

export const statusRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'status',
  component: StatusPage,
});
