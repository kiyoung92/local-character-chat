import { characterDetailRoute, characterEditRoute, characterNewRoute } from './characters';
import { homeRoute } from './home';
import { rootRoute } from './root';
import { sessionRoute } from './sessions';
import { settingsRoute } from './settings';
import { statusRoute } from './status';

// 코드 기반 라우트 트리. 파일 기반 코드 생성은 생성 파일에 린트/타입 검사 억제 주석을 넣으므로 쓰지 않는다.
// 모두 루트 바로 아래의 평평한 라우트다: 목록 경로(/characters, /sessions)는 아직 없으므로 404가 된다.
export const routeTree = rootRoute.addChildren([
  homeRoute,
  characterNewRoute,
  characterDetailRoute,
  characterEditRoute,
  sessionRoute,
  settingsRoute,
  statusRoute,
]);
