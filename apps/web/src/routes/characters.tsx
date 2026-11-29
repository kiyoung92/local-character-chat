import { createRoute } from '@tanstack/react-router';
import { CharacterIdSchema } from '@lcc/shared';
import type { ReactNode } from 'react';

import { CharacterDetailPage } from '../features/characters/CharacterDetailPage';
import { CharacterEditPage } from '../features/characters/CharacterEditPage';
import { CharacterNewPage } from '../features/characters/CharacterNewPage';
import { idParams } from './id-params';
import { rootRoute } from './root';

// 정적 경로 characters/new는 동적 경로 characters/$id보다 우선 일치한다
export const characterNewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'characters/new',
  component: CharacterNewPage,
});

export const characterDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'characters/$id',
  params: idParams(CharacterIdSchema),
  component: CharacterDetailRouteComponent,
});

export const characterEditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: 'characters/$id/edit',
  params: idParams(CharacterIdSchema),
  component: CharacterEditRouteComponent,
});

function CharacterDetailRouteComponent(): ReactNode {
  const { id } = characterDetailRoute.useParams();
  return <CharacterDetailPage characterId={id} />;
}

function CharacterEditRouteComponent(): ReactNode {
  const { id } = characterEditRoute.useParams();
  return <CharacterEditPage characterId={id} />;
}
