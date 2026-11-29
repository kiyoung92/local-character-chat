# 테스트 전략

최종 수정: 2026-11-29

> M1 I2(변경 요청 가드 + 페르소나) 기준 실제 구성이다. vitest 결과: **71 파일 / 1617 테스트 통과** (3회차 검증, typecheck·lint·`make db-drift`·web build도 통과. 이전 기준: M1 PR1 64 / 1229, I2 1회차 71 / 1587, 2회차 71 / 1598, GitHub 협업 설정 58 / 1141, 공개 저장소 전환 보강 시점은 58 / 1103, M0 보강 시점은 56 / 1006. 아래 `패키지별 테스트 파일 수` 표의 파일 수는 M1 PR1 기준이며 I2 신규 파일은 그 아래 목록에 따로 적었다) GitHub 협업 설정 58 / 1141, 공개 저장소 전환 보강 시점은 58 / 1103, M0 보강 시점은 56 / 1006) (단위, 타입, testcontainers 통합, dist 스모크, 정적 인프라 검사 포함, 2026-11-29. M0 시점은 49 / 712). 브라우저 QA는 I2에서 실행했다 (아래 `M1 페르소나 설정`). `make typecheck`, `make lint`, `make db-drift`도 통과. E2E와 eval은 아직 없다. 브라우저 QA는 M0 보강에서는 재실행하지 않았고(UI 변경 없음), M1 PR1에서 실행했다 (`QA passed`).

## 테스트 종류와 도구

| 종류 | 도구 | 위치 | 명령어 | 비고 |
|---|---|---|---|---|
| 정적 검사 | `tsc -b`, ESLint (`--max-warnings 0`) | 전체 | `make typecheck`, `make lint` (`make test` 첫 두 단계) | lefthook pre-commit에서도 실행 |
| 단위 | Vitest 5.1.2 | `<pkg>/test/**/*.test.ts` | `make test-unit` (`*.int.test.ts` 제외) | `packages/testing`의 Fake·스텁 사용. api/worker는 `unplugin-swc`로 데코레이터 메타데이터 변환 |
| 타입 | Vitest typecheck 모드, `expectTypeOf` | `<pkg>/test/**/*.test-d.ts` | `make test` | `packages/shared`, `packages/core`. 브랜드 ID 비할당성, envelope/health 타입, 포트 형태 |
| 통합 | Vitest + `@testcontainers/postgresql`, `@testcontainers/kafka` (testcontainers 12.2.2) | `<pkg>/test/integration/**/*.int.test.ts` | `make test` | 실제 Postgres/Kafka 컨테이너. 실제 Ollama 대신 `OllamaStub` 사용. 컴포즈 스택은 사용하지 않음 |
| dist 스모크 | 통합 테스트 안에서 `node apps/<app>/dist/main.js` spawn | `apps/api/test/integration/api-dist-smoke.int.test.ts`, `apps/worker/test/integration/worker-boot.int.test.ts` | `make test` | tsc 산출물의 데코레이터 메타데이터로 DI가 연결되는지, SIGTERM 시 종료 코드 0인지 확인 |
| 웹 컴포넌트 | Vitest + jsdom + @testing-library/react | `apps/web/test/**/*.test.tsx` (및 `*.test.ts`) | `make test` | 앱 셸·라우팅(404, 딥링크), 홈, 상태 페이지(`/status`), 테마(토글, 인라인 스크립트, 다크 모드), API 클라이언트(`fetchJson`, `sendJson`, `sendNoContent`), `idParams`, 페르소나 설정(`settings-personas.test.tsx`) |
| E2E | Playwright (M1 이후) | 미정 | `make e2e` (현재 플레이스홀더, 종료 코드 0) | |
| eval | 자체 eval 하네스 | `eval/` | `make eval MODEL=qwen3-8b RERANK=off` (미구현) | 기억 회상, 리랭커 on/off 비교 (M4/M6) |

### 파일 명명·구성 규칙 (M0 확정)

- 단위: `<pkg>/test/**/*.test.ts`, 통합: `<pkg>/test/integration/**/*.int.test.ts`, 타입: `<pkg>/test/**/*.test-d.ts`, 웹: `apps/web/test/**/*.test.tsx`.
- 루트 `vitest.config.ts`는 `test.projects: ['packages/*', 'apps/*']`이고 각 패키지에 자체 `vitest.config.ts`가 있다. web은 jsdom + `@vitejs/plugin-react`, shared는 `typecheck.include: ['test/**/*.test-d.ts']`.
- 통합 테스트가 있는 패키지(db, api, worker, adapters)는 `fileParallelism: false`, 긴 타임아웃(`testTimeout` 120초, `hookTimeout` 180초)을 쓴다 (Docker 메모리 약 4GB 제약).
- 테스트 지원 코드는 `test/support.ts`, `test/setup.ts` 등에 둔다.
- 컨테이너 이미지 태그는 `packages/testing/src/containers.ts`의 상수 하나에서만 관리한다. Postgres는 compose와 **같은 태그**(`pgvector/pgvector:0.8.7-pg16`), Kafka는 **다른 이미지**(`confluentinc/cp-kafka:8.4.1`, 힙 `-Xmx256m`). 이유는 [ADR-013](DECISIONS.md).
- 통합 테스트는 `.env`를 읽지 않고 명시적 env 레코드를 전달한다.
- **픽스처 값 규칙**: 테스트의 샘플·비밀 값은 항상 명백한 예시 값만 쓴다. 비밀은 `example-*`, testcontainers Postgres는 `example_user`/`example_test_password`(코드에서는 `TEST_POSTGRES_USER` 상수 사용, 사용자 이름 하드코딩 금지), 도메인은 예약 도메인 `.example`/`.invalid`, IP는 문서용 대역 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24. 사설 IP(10.x, 192.168.x), 실제처럼 보이는 이름·비밀번호는 쓰지 않는다. `infra-config.test.ts`는 `.env.example`의 자격 증명성 키 값에 `example`이 포함되는지 검사한다 ([ADR-020](DECISIONS.md)).
- `drift 가드`: `models-config.test.ts`, `topics-config.test.ts`는 실제 `config/*.yaml`을 로드해 설정 파일과 스키마의 괴리를 막는다.

### 패키지별 테스트 파일 수 (2026-11-29)

| 패키지 | 파일 수 | 주요 내용 |
|---|---|---|
| `packages/shared` | 10 | ids, enums, envelope, health, settings, result, config-schemas, `*.test-d.ts` |
| `packages/core` | 1 | `ports.test-d.ts` |
| `packages/db` | 7 | `migration-files`(마이그레이션 파일·저널·스냅샷 정적 검사), `client`(풀 옵션·타임아웃·에러 리스너), 통합: `migrations`, `seed`, `constraints`(복합 FK, 가드 트리거, CHECK 등), `cli`, `client`(서버 측 타임아웃·25P03) |
| `packages/adapters` | 10 | env, load-env-file, find-workspace-root, models/topics-config, ensure-topics(단위+통합), kafka-factory, ollama-http-client, with-timeout |
| `packages/testing` | 8 | fake-llm-provider, ollama-stub, architecture(`.tsx`도 스캔, 모든 워크스페이스 의존성이 정확한 버전 또는 `workspace:*`인지 검사), **web-source-hygiene**(`apps/web/src`를 TypeScript AST로 스캔해 `as const` 외 단언과 `eslint-disable`/`@ts-ignore`/`@ts-expect-error`/`@ts-nocheck` 금지), **web-styles-contract**(`styles.css`의 `@import 'tailwindcss'`, `@custom-variant dark` 정확한 줄, `--color-*`에 16진수 직접 대입 금지), **web-vite-config**(`@tailwindcss/vite` 플러그인 포함), **infra-config**(정적: compose 프로필·`restart`, `vite.config.ts`의 `allowedHosts`가 `true`가 아님·`changeOrigin: false`, `.gitignore`, `make -n` 출력), **infra-config.int**(`docker compose config --services`, `git check-ignore`) |
| `apps/api` | 12 | health(service/http/int), probes(`kafka.probe` 재연결 경로 포함), zod pipe, http-errors, **host-allowlist**(Host 허용·421·로그 정제), startup-validation(`topics.yaml` 검증 포함), api-dist-smoke |
| `apps/worker` | 5 | worker-lifecycle, image-test-cli, worker-boot(int), topics-cli(int) |
| `apps/web` | 11 | app(셸·내비게이션 `aria-current`), client, status-page, theme, theme-toggle, theme-inline-script, routing(404·딥링크·API 호출 없음), home-page, dark-mode(전체 앱에서 `.dark` 토글), id-params, vite-env. 공용 지원 코드는 `test/support.tsx`(`renderAppAt`: memory history + QueryClient + `createAppRouter`) |

### M1 I2에서 추가된 테스트 (2026-11-29)

I2에서 새로 생긴 파일이다 (새 파일 7개, 기존 64개 → 71개).

| 위치 | 내용 |
|---|---|
| `packages/shared/test/personas.test.ts` | 페르소나 zod 스키마 (trim, 1~80자, 설명 2000자, NUL 거부 메시지, strict 객체, 수정 시 최소 1개 필드) |
| `packages/db/test/pg-error.test.ts` | `pgErrorCode`/`pgErrorConstraint` (에러 또는 `cause`에서 SQLSTATE 추출) |
| `packages/db/test/integration/persona-repository.int.test.ts` | 저장소 CRUD, `sessionCount`(삭제된 대화·캐릭터 제외), soft delete와 대화 `persona_id` 해제, 삭제 후 `not_found`, 20개 병렬 기본 설정이 정확히 1개의 기본을 남기는지, 삭제 대 기본 설정 경쟁 시 500 없음 |
| `apps/api/test/mutation-guard.test.ts` | 변경 요청 가드 판정 매트릭스(순수 함수)와 bare Fastify 훅 |
| `apps/api/test/personas.http.test.ts` | 가짜 저장소로 HTTP 계약(상태 코드·에러 본문) |
| `apps/api/test/integration/personas.int.test.ts` | `createApp` + 컨테이너 + 마이그레이션 + `seedLocalUser`로 AC2.1~2.5 종단 확인, 본문 없는 `DELETE` 204, 빈 JSON 본문 400, 20개 병렬 `PATCH` |
| `apps/web/test/settings-personas.test.tsx` | 설정 화면(목록·빈 상태·폼·기본 토글·삭제 대화상자) |

기존 테스트도 갱신했다: `packages/shared/test/settings.test.ts`(에러 코드 목록), `packages/db/test/migration-files.test.ts`(마이그레이션 4개, `0003` 정적 검사), `packages/db/test/integration/{migrations,cli,constraints}.int.test.ts`(3→4개, 인덱스 정의, CHECK 23514), `apps/web/test/{client.test.ts,app.test.tsx,support.tsx}`(`/settings`가 `GET /api/personas`를 호출하므로 스텁, `/api/health` 호출 없음 단언).

**`<dialog>` 폴리필 (`apps/web/test/dialog-polyfill.ts`)**: jsdom은 `HTMLDialogElement.showModal()`/`close()`를 구현하지 않는다. `apps/web/test/setup.ts`가 `installDialogPolyfill()`을 호출해, 이 두 메서드가 없을 때만 `open` 속성 토글과 `close` 이벤트를 흉내 낸다. 포커스 트랩, `::backdrop`, Esc(`cancel`) 처리는 흉내 내지 않으므로 `cancel`은 테스트가 직접 일으킨다 (실제 대화상자의 포커스 동작은 브라우저 QA로 확인).

### 정적 인프라 테스트 (M0 보강)

`packages/testing/test/infra-config.test.ts`는 설정 파일을 직접 읽어 보안 불변식을 지킨다: `server.allowedHosts: true` 금지(DNS rebinding 방어), Vite 프록시 `changeOrigin: false`, kafka-ui의 `tools` 프로필·`restart: "no"`, `.gitignore`의 `/data/`와 비밀·초안 경로(`git check-ignore` 케이스), `.github/` 템플릿 구조·기본 브랜치 선언·상대 링크 금지, `.github/`·`SECURITY.md`·`CLAUDE.md`의 개인 정보 스캔, Makefile(`make -n`)의 `PROMPT` 처리. `packages/db/test/migration-files.test.ts`는 `0000`~`0002` 순서·저널·스냅샷과 `characters_current_version_id_idx` 유지 등을 검사한다. 스키마와 마이그레이션 일치는 `make db-drift`로 별도 확인한다.

### 마일스톤별 필수 테스트 (완료 기준)

- M0 (완료): typecheck·lint·test 통과, `/health` 정상, 브라우저 QA 통과
- M0 보강 (완료): 위 + `make db-drift` 통과, 코드/보안/DB 리뷰 차단 항목 없음
- 후속: `client.int.test.ts`의 ALTER ROLE을 `IN DATABASE lcc_test`로 한정 (LOW)
- M1: **클라이언트 연결 종료 시 AbortController로 Ollama 스트림까지 끊기는지** 통합 테스트 (필수), 취소·재개
- M2: 분기 경로 단위 테스트
- M3: 중복 이벤트·장애 주입 테스트
- M4: eval 기억 회상 기준선
- M5: E2E 통과
- M5.5: 생성·저장·제공 통합 테스트
- M6: 리랭커 장애 시에도 채팅 정상
- M7: 전체 테스트 + eval 리포트, 삭제 전파 검증

## QA 시나리오

### 상태 페이지 (M0, 재사용 가능)

사전 조건: `make dev` (또는 api + web 기동), `http://127.0.0.1:5173/status` (M1 PR1부터 상태 화면은 `/status`).

1. **정상**: 전체 상태 배지, postgres/kafka/ollama 행, Ollama 버전과 모델 목록(설치 여부·기본 표시), reranker/imageGenerator 상태가 `/api/health`와 일치한다. 10초 자동 갱신과 "새로고침" 버튼이 동작한다.
2. **Kafka 중지** (`docker compose stop kafka`): `degraded`와 kafka `down`이 텍스트로 표시된다 (색만으로 구분하지 않음). 기동 후 api 재시작 없이 `up`으로 복귀한다.
3. **Postgres 중지**: `down` (503)이 표시되고 api 프로세스는 유지되며 기동 후 복구된다.
4. **api 중지**: "API에 연결할 수 없습니다" 오류 상태가 표시되고(빈 화면 아님) api 복귀 시 자동 복구된다. 응답 형식 불일치 시 "응답 형식이 올바르지 않습니다".
5. **오래된 데이터 표시**: 갱신 실패 시 이전 데이터가 최신처럼 보이지 않아야 한다 (QA 1회차 지적 사항, 수정됨).
6. **테마**: 시스템/라이트/다크 토글을 키보드로 조작할 수 있고, 포커스 링이 보이며(1회차 지적, 수정됨), 선택 상태가 텍스트로도 표시된다. 새로고침 시 깜빡임(FOUC) 없이 저장된 테마가 적용되고, `system`에서는 OS 테마 변경이 즉시 반영된다. localStorage `lcc.theme`에 잘못된 값이 있으면 `system`으로 처리한다.

### M1 UI 기반 (M1 PR1, 재사용 가능)

사전 조건: web 기동 (`http://127.0.0.1:5173`). 이 라우트들은 API를 호출하지 않으므로 api가 꺼져 있어도 동작한다 (헤더/셸은 항상 표시).

1. **홈**: "캐릭터" 섹션에 빈 상태 "아직 캐릭터가 없습니다"와 "캐릭터 만들기" 링크(→ `/characters/new`), "최근 대화" 섹션에 "아직 대화가 없습니다."가 표시된다.
2. **내비게이션 `aria-current`**: "설정"(`/settings`), "상태"(`/status`) 링크는 해당 경로에서만 `aria-current="page"`이다 (정확 일치). 404 하위 경로(예: `/status/foo`)에서는 어느 링크도 현재로 표시되지 않는다. 제목 링크 "로컬 캐릭터 채팅"은 `/`로 이동한다.
3. **404**: `/does-not-exist`, UUID 형식이 아닌 `$id`(`/characters/not-a-uuid`, `/sessions/123`)에서 "페이지를 찾을 수 없습니다"와 "홈으로 이동" 링크가 표시되고 헤더가 유지되며 네트워크 호출이 없다.
4. **딥링크**: 유효한 UUID의 `/characters/<uuid>`, `/characters/<uuid>/edit`, `/sessions/<uuid>`, `/characters/new`, `/settings`를 주소창에 직접 입력/새로고침해도 해당 플레이스홀더("준비 중")가 표시된다.
5. **두 테마**: 위 화면 전부가 라이트·다크에서 읽을 수 있고(대비), 포커스 링이 보인다.
6. **반응형**: 1280px 폭과 375px 폭 모두 가로 스크롤 없이 표시된다.
7. 상태 화면 `/status`는 위 "상태 페이지 (M0)" 시나리오 1~6을 그대로 적용한다.

M1 PR1 QA에서 브라우저로 확인하지 못한 항목: OS 테마의 실시간 변경, 실제 375px 창(iframe으로 대체), 잘못된 형식 값 시의 안내 문구, FOUC 깜빡임의 육안 확인.

### M1 페르소나 설정 (M1 I2, 재사용 가능)

사전 조건: `make dev` (api + web + Postgres 기동, `make migrate && make seed` 완료), `http://127.0.0.1:5173/settings`. 브라우저가 보내는 요청은 Vite 프록시를 거쳐 변경 요청 가드를 통과한다.

1. **빈 상태와 생성**: 페르소나가 없으면 "아직 페르소나가 없습니다"와 "페르소나 추가" 버튼이 보인다. 모든 컨트롤에 레이블이 있고 키보드만으로 조작할 수 있다. 이름 80자, 설명 2000자 힌트(`n/80`, `n/2000`)가 보인다.
2. **기본 토글 포커스** (D1 회귀): "기본으로 설정"/"기본 해제"를 누른 뒤 요청 중에도 버튼이 `aria-disabled`/`aria-busy`일 뿐 `disabled`가 아니므로 포커스를 잃지 않는다. 요청 중 포커스가 유지되며 완료 후 "저장했습니다" 상태 메시지(`aria-live` polite)가 나온다. 기본은 항상 최대 1개이고 텍스트 배지 "기본"으로도 구분된다.
3. **375px 긴 이름** (D2 회귀): 공백 없는 80자 이름이 375px 폭에서 가로 스크롤 없이 줄바꿈된다 (`overflow-wrap`, `min-w-0`).
4. **필드 오류·상태 메시지 해제** (D3 회귀): 이름을 비우고 저장하면 필드 오류가 나오고 첫 오류 필드에 포커스가 간다. 오류를 고쳐 다시 입력하면 이전 필드 오류와 상태 메시지가 사라진다.
5. **삭제 대화상자**: "삭제" 클릭 → 제목 "페르소나 삭제", 이름과 영향받는 대화 수 문구가 보이고 초기 포커스가 "취소"에 있다. Esc·"취소"로 닫으면 포커스가 삭제 버튼(트리거)으로 돌아온다. "삭제" 확인 후 목록에서 사라지고 "삭제했습니다" 상태가 나오며 포커스가 "페르소나 추가"로 간다. 요청 중에는 두 버튼이 비활성이고 Esc가 무시되며, 브라우저가 대화상자를 강제로 닫아도(코드 리뷰 LOW) 다시 열려 사용할 수 있다.
6. **NUL 400**: 이름 또는 설명에 NUL(`\u0000`)을 포함한 요청은 500이 아니라 400 `VALIDATION_FAILED`(메시지 "사용할 수 없는 문자가 포함되어 있습니다.")이다. `curl`로 확인한다 (`Origin` 헤더 필요, [API 명세](API.md#변경-요청-가드-m1-i2)).
7. **API 가드**: `curl`로 `Origin: http://evil.example` 헤더를 붙여 변경 요청을 보내면 403 `FORBIDDEN`이고 DB 변경이 없다. `Content-Type: text/plain` 본문은 415.

I2 QA에서 브라우저로 확인하지 못한 항목: 삭제 대화상자의 "이 페르소나를 쓰는 대화 N개는 페르소나 없이 계속됩니다" 문구(N>0)는 대화(세션)가 아직 생성될 수 없어 실행하지 못했다 (I4 이후 확인). 3회차(LOW 수정 후) 브라우저 QA 회귀 확인 결과는 [기능 기록](features/2026-11-29-m1-mutation-guard-personas.md)에서 확인한다.

### 후보 (M1 이후)

캐릭터 생성 → 세션 생성 → 스트리밍 채팅 → 취소/재개 → 재생성/분기 전환 → 아바타 생성.

## 테스트 계정

계정 기능 없음. 고정 `local` 사용자를 `make seed`로 시드한다 (`LOCAL_USER_ID`, `display_name = 'local'`, 멱등). 로그인 절차와 비밀번호는 없다.

## 불안정 테스트

- `ensure-topics` 통합 테스트: 간헐 실패가 있었고, 시간 제한이 있는 `vi.waitFor`로 수정함 (M0 수정 사이클 1, 현재 안정).
- 알려진 불안정 테스트 없음. 통합 테스트는 Docker 메모리(약 4GB)에 민감하므로 다른 컨테이너 때문에 시작 타임아웃이 날 수 있다.
