# M1 PR1: 웹 UI 기반

최종 수정: 2026-11-29

## 개요

상태: 완료 (병합됨, 이슈 #3 / PR #4)

M1 대화 마일스톤의 7개 PR 중 첫 번째(I1)다. 브랜치 `feature/m1-web-ui-foundation`, 이슈 #3 / PR #4로 `develop`에 병합되었다. 후속 화면(캐릭터, 세션, 채팅)이 올라갈 UI 기반(Tailwind v4, shadcn 방식 컴포넌트, TanStack Router, 앱 셸, 홈, 플레이스홀더, 404)을 만들고, M0 상태 페이지와 테마 토글을 Tailwind로 전환한다. API·데이터 변경은 없다. 같은 브랜치에 `CLAUDE.md`의 "Claude는 사용자가 명시적으로 요청할 때만 병합" 규칙 변경이 포함된다 ([ADR-021](../DECISIONS.md)).

관련 결정: [ADR-011](../DECISIONS.md), [ADR-012](../DECISIONS.md), M1 동작 결정은 [REQUIREMENTS](../REQUIREMENTS.md#m1-동작-결정).

## 요구사항

인수 기준 (승인된 계획):

- AC1.1 `make typecheck`, `make lint`(`--max-warnings 0`), `make test` 통과. `apps/web/src`에 `as const` 외 `as` 단언, `eslint-disable`/`@ts-ignore`/`@ts-expect-error`/`@ts-nocheck`가 없다 (vendoring한 컴포넌트 포함). 규칙 완화 없음.
- AC1.2 의존성은 정확한 버전으로 고정, `apps/web`의 `@lcc/*` 의존은 `@lcc/shared`뿐.
- AC1.3 `/status`가 M0 QA 시나리오 1~6과 같은 동작·문구·역할·`aria-live`·오래된 데이터 표시·10초 갱신·"새로고침"·오류 문구를 유지하고, 상태를 색만으로 구분하지 않으며 포커스 링이 보인다.
- AC1.4 알 수 없는 경로 또는 UUID 형식이 아닌 `$id`는 한국어 404 "페이지를 찾을 수 없습니다" + `/` 링크, 헤더 유지, 네트워크 호출 없음.
- AC1.5 다크 모드는 `<html>`의 `.dark`로, Tailwind `@custom-variant dark (&:where(.dark, .dark *));`.
- 홈(D16): "캐릭터" 섹션의 빈 상태 "아직 캐릭터가 없습니다" + "캐릭터 만들기" 링크, "최근 대화" 섹션의 "아직 대화가 없습니다.".

## 구현 계획

- 보안 리뷰: 필요 / DB 리뷰: 불필요 / QA: 필요
- 소유자 승인: 의존성 6개(아래), 상태 페이지·`ThemeToggle`의 즉시 Tailwind 전환(선택지 B), `Button`에 `asChild`·Radix 없음.
- 라우팅: 코드 기반 TanStack Router (파일 기반 생성 파일은 `eslint-disable`/`ts-nocheck`를 포함하고, 라우터 플러그인은 자체 완결형 `vite.config` 테스트를 깨뜨림. [ADR-011](../DECISIONS.md)).
- 신규 의존성 (정확한 버전): `@tanstack/react-router` 1.170.46, `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.7.1, `tailwindcss` 4.3.5, `@tailwindcss/vite` 4.3.5. 미도입: 라우터 플러그인/devtools, `@radix-ui/*`, `lucide-react`, `tw-animate-css`, shadcn CLI.
- 소유: `frontend-developer`(`apps/web` 소스·`package.json`·`vite.config.ts`·`index.html`·lockfile), `test-engineer`(모든 테스트).

## 구현 내역

변경 범위 (경로는 저장소 루트 기준):

- `apps/web/package.json`, `pnpm-lock.yaml`: 위 의존성 추가 (설치 스크립트 없음).
- `apps/web/vite.config.ts`: `@tailwindcss/vite` 플러그인만 추가. `index.html`: 제목 "로컬 캐릭터 채팅", FOUC 인라인 스크립트는 그대로.
- `apps/web/src/router.ts`: `createAppRouter({ queryClient, history? })`, `AppRouter` 타입, `Register` 선언. `src/routes/*`: 루트 라우트(`notFoundComponent`), 평평한 라우트 트리, `id-params.ts`(zod `safeParse` 기반 UUID 검증, 실패 시 라우트 불일치 → 404).
- `apps/web/src/main.tsx`: `RouterProvider`로 교체, `App.tsx` 삭제.
- `apps/web/src/app/AppShell.tsx`: 헤더(제목 링크, `nav aria-label="주요 메뉴"`의 "설정"/"상태", `ThemeToggle`), `main`.
- `apps/web/src/features/*`: `HomePage`, 플레이스홀더(`CharacterNewPage`, `CharacterDetailPage`, `CharacterEditPage`, `SessionPage`, `SettingsPage`), `NotFoundPage`. 모두 정적, API 호출 없음. 상태 페이지는 `features/status`에서 Tailwind로 전환(BEM CSS 삭제, 테스트용 훅은 `data-` 속성).
- `apps/web/src/components/ui/button.tsx`, `card.tsx`, `components/EmptyState.tsx`, `PlaceholderPage.tsx`, `lib/utils.ts`(`cn`): shadcn 방식 컴포넌트를 손으로 옮김.
- `apps/web/src/styles.css`: Tailwind 토큰, `@theme inline`, `--status-*` ([ADR-012](../DECISIONS.md)).
- 테스트(`test-engineer`): `apps/web/test`에 `routing`, `home-page`, `dark-mode`, `id-params`, `theme-inline-script`, `support.tsx` 추가 및 `app`, `status-page`, `theme-toggle` 갱신(BEM 클래스 선택자를 역할/텍스트/`data-` 훅으로 교체, 단언 약화 없음). `packages/testing/test`에 `web-source-hygiene`, `web-styles-contract` 추가, `architecture`, `web-vite-config` 확장.
- 문서: `CLAUDE.md` 병합 규칙, 이 문서 세트.

## 검증 이력

### 1회차

| 항목 | 결과 |
|---|---|
| `make test` | 64 파일 / 1229 테스트 통과 (LOW 반영 전 실행). LOW 반영 후 재실행: 64 파일 / 1229 테스트 통과 (typecheck·lint 통과, web build 통과) |
| `make typecheck` / `make lint` / `pnpm --filter @lcc/web run build` | 통과 |
| QA | `QA passed`: `/status`에서 M0 시나리오 1~6, 앱 셸·홈·플레이스홀더, 404(API 호출 없음), 딥링크, 라이트·다크 두 테마, 1280px과 375px(iframe) |
| 브라우저로 확인하지 못한 항목 | OS 테마 실시간 변경, 실제 375px 창, 잘못된 형식 값의 안내 문구, FOUC 깜빡임의 육안 확인 |
| 코드 리뷰 | `No blocking findings`. LOW 4건 (모두 반영): 404 하위 경로에서 내비게이션 `aria-current`(정확 일치로 수정), `CLAUDE.md` 릴리스 병합 확인 참조, `group` 클래스 가드 테스트 누락, 버튼 `cursor-pointer` |
| 보안 리뷰 | `No security blockers`. 설치 스크립트 없음, sha512 무결성 확인, 새 advisory 없음. 기존 moderate advisory(glob/minimatch/esbuild, testcontainers·drizzle-kit 경유)는 이번 변경과 무관. 참고: `tailwind-merge` 3.7.1과 `isbot` 5.2.4가 매우 최근에 게시됨 |
| DB 리뷰 | 해당 없음 (DB 변경 없음) |

## 커밋

이슈 #3 / PR #4로 병합됨 (Squash and merge). 해시는 문서에 적지 않는다.

## 후속 작업

- LOW 반영 후 `make test` 재실행 결과 기입.
- 이후 PR(I2~I7)에서 해소할 문서 모순은 [PROJECT_STATUS](../PROJECT_STATUS.md)의 "문서 모순" 표 참고.
- 병합은 사용자가 명시적으로 요청할 때만 수행한다.
