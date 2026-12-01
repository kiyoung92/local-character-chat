# 테스트 전략

최종 수정: 2026-11-30

> M1 I6b(채팅 스트리밍 웹 UI) 기준 실제 구성이다. vitest 결과: **131 파일 / 3719 테스트 통과** (I6b 최종 `make test`, 2026-11-30, 건너뜀 없음, 297 s, 웹 29 파일 / 827 테스트). 이전 기준: I6b 1회차 130 / 3686, I6a 최종 123 / 3494, I6a 1회차 122 / 3458, I5 최종 105 / 2983, I5 1회차 104 / 2965, I4 3회차 100 / 2836, I4 1회차 100 / 2825, 2회차 100 / 2833, I3 3회차 88 / 2339, I3 2회차 88 / 2337, I3 1회차 88 / 2303, I2 3회차 71 / 1617, I2 1회차 71 / 1587, 2회차 71 / 1598, M1 PR1 64 / 1229, GitHub 협업 설정 58 / 1141, 공개 저장소 전환 보강 58 / 1103, M0 보강 56 / 1006, M0 49 / 712. 테스트는 단위, 타입, testcontainers 통합, dist 스모크, 정적 인프라 검사를 포함한다. 아래 `패키지별 테스트 파일 수` 표의 파일 수는 M1 PR1 기준이며 I2·I3·I4·I5·I6a·I6b 신규 파일은 그 아래 목록에 따로 적었다. `make test`는 네트워크와 토크나이저 캐시 없이 통과한다. 브라우저 QA는 I2·I3·I4에서 실행했고(I5와 I6a는 UI가 없어 QA 불필요, I6b에서 실행)(아래 `M1 페르소나 설정`, `M1 캐릭터 편집기`, `M1 대화·모델 선택`, `M1 채팅 화면`), M0 보강에서는 재실행하지 않았다(UI 변경 없음). E2E와 eval은 아직 없다.

## 테스트 종류와 도구

| 종류 | 도구 | 위치 | 명령어 | 비고 |
|---|---|---|---|---|
| 정적 검사 | `tsc -b`, ESLint (`--max-warnings 0`) | 전체 | `make typecheck`, `make lint` (`make test` 첫 두 단계) | lefthook pre-commit에서도 실행 |
| 단위 | Vitest 5.1.2 | `<pkg>/test/**/*.test.ts` | `make test-unit` (`*.int.test.ts` 제외) | `packages/testing`의 Fake·스텁 사용. api/worker는 `unplugin-swc`로 데코레이터 메타데이터 변환 |
| 타입 | Vitest typecheck 모드, `expectTypeOf` | `<pkg>/test/**/*.test-d.ts` | `make test` | `packages/shared`, `packages/core`. 브랜드 ID 비할당성, envelope/health 타입, 포트 형태 |
| 통합 | Vitest + `@testcontainers/postgresql`, `@testcontainers/kafka` (testcontainers 12.2.2) | `<pkg>/test/integration/**/*.int.test.ts` | `make test` | 실제 Postgres/Kafka 컨테이너. 실제 Ollama 대신 `OllamaStub` 사용. 컴포즈 스택은 사용하지 않음 |
| dist 스모크 | 통합 테스트 안에서 `node apps/<app>/dist/main.js` spawn | `apps/api/test/integration/api-dist-smoke.int.test.ts`, `apps/worker/test/integration/worker-boot.int.test.ts` | `make test` | tsc 산출물의 데코레이터 메타데이터로 DI가 연결되는지, SIGTERM 시 종료 코드 0인지 확인 |
| 웹 컴포넌트 | Vitest + jsdom + @testing-library/react | `apps/web/test/**/*.test.tsx` (및 `*.test.ts`) | `make test` | 채팅 화면(I6b: SSE 파서, 전송·스트리밍, 입력 키, 상태 렌더링, 페이지네이션), 앱 셸·라우팅(404, 딥링크), 홈, 상태 페이지(`/status`), 테마(토글, 인라인 스크립트, 다크 모드), API 클라이언트(`fetchJson`, `sendJson`, `sendNoContent`), `idParams`, 페르소나 설정(`settings-personas.test.tsx`) |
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

### M1 I3에서 추가된 테스트 (2026-11-29)

I3에서 새로 생긴 테스트 파일 17개이다 (71개 → 88개).

| 위치 | 내용 |
|---|---|
| `packages/shared/test/characters.test.ts` | 캐릭터 zod 스키마: 한도(이름 80, 설명 20000, 텍스트 10000, post-history 5000, 목록 개수·항목), 공백 항목 거부와 path, NUL·단독 서러게이트, 알 수 없는 키, 발행 요청의 필수 필드(`baseVersionNo` 포함), 토큰 추정 요청의 허용 키 |
| `packages/db/test/prompt-hash.test.ts` | `prompt_hash`가 결정적이고, 프롬프트에 영향을 주는 필드·`lang`이 바뀌면 달라지며 이름은 영향 없음 |
| `packages/db/test/integration/character-repository.int.test.ts` | 생성의 원자성(실패 시 롤백), 발행(`base+1`, 이전 버전 불변, 409), 20개 병렬 발행 = 성공 1 + 409 19 + 500 없음, 발행 대 삭제 경쟁(404, 500 없음), `PATCH` 대 발행 병행, 삭제 후 `not_found`, 목록 정렬, `sessionCount`(삭제된 대화 제외). 발행 잠금 모드(`FOR NO KEY UPDATE`) 검증 테스트(자식 행 INSERT가 막히지 않음, 발행끼리는 직렬화)는 보강 중이다 ([기능 기록](features/2026-11-29-m1-character-crud.md)) |
| `packages/adapters/test/tokenizer/*.test.ts` | 매니페스트 검증(저장소·리비전 형식), 휴리스틱 카운터, HF 토큰 카운터 로딩(없음/체크섬 불일치/잘못된 JSON), `createTokenEstimator`의 대체와 경고 1회, 다운로더(크기 상한·sha256·원자적 이름 변경·gated 건너뛰기·토큰 비출력). 합성 토크나이저 픽스처는 `test/fixtures/tokenizers/example__tiny/<rev>/` |
| `packages/adapters/test/integration/tokenizer-parity.int.test.ts` | 캐시된 `Qwen/Qwen3-8B` 파일이 있을 때만 실행(없으면 건너뜀). Python `tokenizers`로 구한 정답 개수와 비교 (1회차 13/13 일치, 영어·한국어·이모지·코드·줄바꿈) |
| `apps/api/test/characters.http.test.ts` | 가짜 저장소·추정기로 HTTP 계약 (`createApiFastifyAdapter` 사용), 413, 404/409 본문, `token-estimate` 라우트가 `:id`와 겹치지 않음 |
| `apps/api/test/api-exception-log.test.ts` | 5xx 로그에 `{ errName, pgCode, constraint, 스택 프레임 }`만 남고 메시지·`cause`·쿼리 파라미터·여러 줄 메시지가 없음 (`internalErrorLog`) |
| `apps/api/test/integration/characters.int.test.ts` | `createApp` + 컨테이너로 AC1~AC14 종단 확인, 20개 병렬 발행, 최악 본문 수용과 4 MiB 초과 413, 토큰 추정 한도 |
| `apps/web/test/character-form-state.test.ts` | 폼 상태 순수 함수 (요청 변환, dirty 판정, 추정 페이로드) |
| `apps/web/test/character-editor.test.tsx` | 편집기: 필드·레이블·글자 수 힌트, 서버 오류 매핑(`alternateGreetings.2` → 항목 3), 첫 오류 포커스, 목록 추가·삭제 포커스, 저장 중 `aria-disabled`/단일 요청, 409와 "최신 버전 불러오기", 404, 발행 후 `PATCH` 실패 재시도 |
| `apps/web/test/character-detail.test.tsx` | 상세·삭제 대화상자(이름, 대화 수 문구 N=0/N>0), 삭제 후 홈과 플래시, 404 |
| `apps/web/test/character-token-estimate.test.tsx` | 디바운스, 이전 요청 취소, 빈 입력은 요청 없음, 휴리스틱 표시, 초과 경고, 실패 문구 |
| `apps/web/test/unsaved-changes.test.tsx` | 저장하지 않은 변경 이탈 대화상자(`나가기`/`계속 편집`), 저장 후 이동은 차단하지 않음 |

기존 테스트도 갱신했다: `packages/shared/test/{enums,personas}.test.ts`, `packages/adapters/test/env.test.ts`(`TOKENIZER_CACHE_DIR`), `packages/core/test/ports.test-d.ts`(`TokenCounter`), `apps/api/test/{support.ts,personas.http.test.ts}`(`TOKENIZER_CACHE_DIR`은 존재하지 않는 예시 경로, 프로덕션과 같은 `createApiFastifyAdapter`), `apps/web/test/{home-page,routing,app,settings-personas}.test.tsx`와 `support.tsx`("API 호출 없음" 단언을 정확한 호출 단언으로 바꿈: `/`는 이제 `GET /api/characters`를 호출, `/characters/new`와 잘못된 id는 여전히 호출 없음), `packages/testing/test/{infra-config,web-styles-contract}.test.ts`.

인프라 테스트 변경: 자격 증명 정규식을 `_` 구간 단위로 바꿔(예: `*_TOKEN`/`*_KEY`/`*_PASSWORD`는 계속 잡고 `TOKENIZER_CACHE_DIR`은 잡지 않음) 키 이름 일부로 오탐하지 않도록 했다 (완화가 아니라 정밀화). `TOKENIZER_CACHE_DIR` 기본값이 `env.ts`와 일치하는지, `make tokenizers`/`.PHONY`/`help`/`setup`의 `SKIP_TOKENIZERS`, `.cache/tokenizers`와 `/.vitest/`의 gitignore 여부를 검사한다. `web-styles-contract`는 `--destructive-text` 토큰의 라이트·다크 값과 대비를 검사한다.

토크나이저 일치 테스트를 직접 돌리려면 먼저 `make tokenizers`로 캐시를 받는다 (`make test`는 캐시가 없으면 이 테스트만 건너뛴다).

### M1 I4에서 추가된 테스트 (2026-11-29)

I4에서 새로 생긴 테스트 파일 12개이다 (88개 → 100개).

| 위치 | 내용 |
|---|---|
| `packages/shared/test/macros.test.ts` | `substituteMacros`(대소문자 무시, 한 번만 치환, 공백 포함·다른 매크로 유지, 치환값 재검사 없음)와 `macroUserName`(ko "사용자", 그 외 "User") |
| `packages/shared/test/sessions.test.ts` | 세션 zod 스키마: 제목(trim, 80자, NUL·단독 서러게이트), 생성 기본값, `greetingIndex` 범위, strict(알 수 없는 키, `rerankMode`), 수정 최소 1개, 목록 쿼리 `limit` 정규식(`1e1`, 공백, 0, 201 거부), 메시지 쿼리가 모든 키를 거부 |
| `packages/shared/test/models.test.ts` | `/api/models` 응답 스키마 (`installed` null, `purposes`) |
| `packages/db/test/integration/session-repository.int.test.ts` | 저장소 통합 테스트(AC1~AC17, AC21). 기본값·고정 버전, 첫 인사 메시지(원문, 빈/공백 인사는 메시지 없음, `active_leaf_id`), 오류 우선순위, **잠금 SQL 텍스트**(`for share` 단일 테이블, 페르소나 `for share`), **생성 대 페르소나 삭제**(결정적 잠금 순서 + 20쌍 동시 실행), **생성 대 캐릭터 삭제**, **생성 대 발행**(발행이 `FOR NO KEY UPDATE`로 기다리고 반대도 성립, 20개 생성 + 1개 발행), 모든 경로의 가시성(삭제된 대화·삭제된 캐릭터), 목록 정렬·`limit`·미리보기·**EXPLAIN 정렬 테스트**, 수정(`last_active_at` 불변, 재조회 실패 시 `not_found`), 삭제, 활성 경로 |
| `apps/api/test/sessions.http.test.ts` | 가짜 저장소로 HTTP 계약(상태 코드·에러 본문·우선순위), 가드·Host 허용 목록, `?before=`/`?limit=` 메시지 쿼리 400 |
| `apps/api/test/models.http.test.ts` | 가짜 Ollama 클라이언트로 `/api/models`: 정상, 장애(200, `installed` null), 접근 제어 |
| `apps/api/test/integration/sessions.int.test.ts` | `createApp` + 컨테이너로 생성→조회→목록→메시지→수정→삭제→404 종단 흐름, 오류 응답, **세션 API가 Ollama에 요청하지 않음**, 가시성·개수(페르소나·캐릭터 `sessionCount`), 가드(DB 변경 없음), 혼합 동시성(생성 + 페르소나 삭제 + 캐릭터 삭제 + 발행에서 500·데드락 없음) |
| `apps/api/test/integration/models.int.test.ts` | `createApp`으로 정상, Ollama 장애·멈춤(시간 제한 안에 200 `down`), 접근 제어 |
| `apps/web/test/new-session-dialog.test.tsx` | "새 대화" 대화상자: 열기·닫기·포커스, 페르소나·모델·첫 인사 선택, 시작(요청 1회, `aria-disabled`/`aria-busy`), 오류 처리(404/409/400 매핑), 모델 목록 로딩·실패 시 폴백 |
| `apps/web/test/session-display.test.ts` | 표시 순수 함수 (기본 제목, 매크로 치환, 미리보기 줄임) |
| `apps/web/test/session-list.test.tsx` | 홈 "최근 대화"(상태·항목)와 캐릭터 상세 "이 캐릭터와의 대화" |
| `apps/web/test/session-page.test.tsx` | 대화 화면: 헤더, 제목 인라인 수정, 모델 선택(되돌리기·안내), 메시지, 삭제, 찾을 수 없음·불러오기 실패, **제목·모델 저장이 겹칠 때 `useUpdateSession` 직렬화** |

기존 테스트도 갱신했다: `packages/adapters/test/models-config.test.ts`(`selectableChatProfile`), `packages/db/test/integration/{character-repository,persona-repository}.int.test.ts`와 `support.ts`(`waitForLockWaiter`의 `expectedWaiters`/`queryPattern` 인자), `apps/api/test/integration/api-dist-smoke.int.test.ts`, `apps/web/test/{app,home-page,character-detail,routing,settings-personas}.test.tsx`와 `support.tsx`(홈이 `GET /api/sessions?limit=20`, 캐릭터 상세가 `GET /api/sessions?characterId=<id>`도 호출하므로 정확한 호출 단언 갱신, `PlaceholderPage` 삭제로 `/sessions/<uuid>` 딥링크 단언 변경).

**경쟁(race) 테스트 패턴 (DB 저장소 통합 테스트)**

- `withWideRepositories(connections, run)` (`session-repository.int.test.ts`): 동시 호출 수 이상의 연결을 허용하는 **전용 넓은 풀**(`max: connections`, `applicationName: 'lcc-db-test-wide'`)에서 세 저장소(세션·캐릭터·페르소나)를 만들어 `run`에 넘기고 끝나면 풀을 닫는다. 공용 풀(max 4)에서는 drizzle `transaction()`이 `pool.connect()`를 먼저 호출하고 pg-pool 대기열이 FIFO라 먼저 넘긴 20개 호출이 뒤의 20개보다 항상 앞서 실행되어 경쟁이 사라지기 때문이다.
- 20쌍 테스트는 생성과 삭제(`remove`)를 **교차 배치**(`create`, `remove`, `create`, `remove`…)해 서로 겹치게 하며, 검증은 "500 없음, 40P01 없음, 삭제된 페르소나·캐릭터에 붙은 세션 없음"이다. 실제로 겹쳤는지 확인하는 단언은 없다 (후속 LOW, [프로젝트 현황](PROJECT_STATUS.md#i4-후속-작업-i4-리뷰qa에서-도출)). 잠금 순서의 정확성은 별도 **결정적 테스트**(한 연결이 잠금을 쥔 채 멈추고 다른 호출이 기다리는지 확인)가 보장한다.
- `waitForLockWaiter(pool, expectedWaiters = 1, queryPattern = '%')` (`packages/db/test/integration/support.ts`): 최대 10초 동안, `wait_event_type = 'Lock'`이고 `pg_blocking_pids`가 비어 있지 않은 **활성** 백엔드(자기 자신 제외, 같은 데이터베이스)가 `expectedWaiters`개 이상일 때 돌아온다. `queryPattern`(`ILIKE`)으로 막힌 문장을 좁힐 수 있다.  대기 판정을 활성 상태·차단 PID 조건으로 좁혔다 (I4 리뷰 반영).
- **EXPLAIN 정렬 테스트**: 목록 쿼리를 캡처해 (1) SQL 텍스트가 `order by "last_active_at" desc nulls last, "id" asc`인지 확인하고, (2) 트랜잭션 안에서 `SET LOCAL enable_sort = off` 후 `EXPLAIN (FORMAT JSON)`을 실행해 계획에 평범한 `Sort` 노드가 없고 `chat_sessions_owner_last_active_idx`를 쓰는지 확인한다 (`Incremental Sort`는 인덱스 순서를 쓰므로 허용). **대조군** 테스트는 `nulls last`를 뺀 같은 쿼리에서 `Sort`가 남는 것을 확인해 단언이 실제로 구분함을 보인다.

**웹 `stubAppApi` (`apps/web/test/support.tsx`)**: 캐릭터(`stubCharacterApi`), 페르소나(`stubPersonaApi`)에 더해 `/api/sessions`(목록, 생성, 상세, 수정, 삭제, 메시지)와 `/api/models`를 **메모리에서 서버 규칙대로** 처리하는 앱 전체 대역 서버다. 옵션 `sessions`, `messages`(대화 ID별 활성 경로), `models`, `interceptApi`(캐릭터 이외 요청 가로채기)를 받으며, 호출 기록(`requests`/`calls`/`mutations`)은 모든 경로를 합친 것이다. 미리보기는 서버처럼 원문 200자로 자른다 (`SESSION_MESSAGE_PREVIEW_LENGTH`).

### M1 I5에서 추가된 테스트 (2026-11-30)

I5에서 새로 생긴 테스트 파일 5개이다 (100개 → 105개). 1회차 104 / 2965, 리뷰 반영(수정 1회) 후 105 / 2983. 이후 단언을 조이는 작은 변경은 테스트 수를 바꾸지 않는다.

| 위치 | 내용 |
|---|---|
| `apps/api/test/chat-context-builder.test.ts` | 빌더 단위 테스트 (가짜 추정기 + 호출 기록 spy, 78개): 슬롯 순서와 ② 부재, ① 정확한 내용(머리말 + `\n\n` + 캐릭터 정의, 언어별), ⑥ 언어별·`postHistoryInstructions` 유무, 모든 텍스트의 매크로 치환(페르소나 이름이 `{{char}}`인 경우 리터럴 유지, 페르소나 없음 시 ko "사용자" / 그 외 "User"), 상태 필터와 개수 비포함, 기록 크기를 바꿔 가며 `estimate + 1000 ≤ num_ctx`와 정확한 비용 계산, 정확히 k개가 들어가는 경계, 큰 중간 메시지에서 멈추는 연속 구간, 첫 인사 제외 가능, `firstIncludedMessageId` null 경우, 고정 슬롯 항상 존재, 프로필별 `num_ctx`(16384 대 8192, 512 → available 0 → overflow), 휴리스틱·불일치 토크나이저의 120%와 보고 값, `fixed === available` 경계(성공, 기록 없음), 같은 입력의 깊은 동일성(결정성), 추정기 호출 횟수(고정 슬롯 4개/3개 + 방문한 기록, 같은 텍스트 두 번 세지 않음), 빌더 소스에 I/O·DB·어댑터 import가 없음(정적 import 지정자 검사) |
| `apps/api/test/platform-templates.test.ts` | 템플릿 (18개): 3개 언어 모두 비어 있지 않음, 매크로는 `{{char}}`/`{{user}}`만, NUL 없음, ko 머리말 원문(`의 입장에서만`) 일치, ⑥이 언어마다 다름 |
| `apps/api/test/chat-context-types.test.ts` | 컴파일 타임 구조 대입성: `@lcc/db`의 `ChatContextVersionRecord` → `ContextCharacterVersion`, `SessionMessageRecord` → `ContextHistoryMessage`, `@lcc/adapters`의 `TokenEstimator` → `ContextTokenEstimator`를 `expectTypeOf().toExtend`로 확인하고 음성 대조군을 둔다. `tsc`가 강제한다 (`make typecheck`) |
| `apps/api/test/character-definition-text.test.ts` | 캐릭터 정의 텍스트 회귀 (7개): `CharacterDefinitionParts` 확대 뒤에도 출력이 같음, 빈 필드 생략 |
| `apps/api/test/integration/context-builder-tokenizer.int.test.ts` | **캐시 게이트** 통합 테스트 (9개): 실제 Qwen3 토크나이저 캐시(`make tokenizers`)가 없으면 건너뛴다. 이번 실행은 캐시가 있어 실제로 실행되었다. Qwen3 ChatML을 직접 렌더링해(system 메시지는 맨 위에 합침, ` /no_think`, 빈 think 프라이머) 빌더 추정 ≥ 실제 토큰 수를 확인 (ko, ko + 페르소나, en, ja, 이모지·코드). 타이밍: (a) 스키마 최대 ① 초과, (b) 약 3000 토큰 ① + 짧은 메시지 2000개, (c) 메시지 10,000개를 `console.info`로 출력하고 5000 ms 미만 단언 |

기존 테스트 변경: `packages/db/test/integration/session-repository.int.test.ts`에 `getChatContextSource` 블록 추가 (1회차에 17개, 리뷰 반영에서 14개 추가). 내용: 고정 버전 내용(이후 발행해도 변함 없음), 현재 캐릭터 이름(이름 변경 반영), 페르소나 이름·설명, 페르소나 없음·삭제됨 → `null`, 활성 경로가 `listActivePath`와 같음, 삭제된 세션·캐릭터·다른 소유자·없는 ID → `not_found`, **트랜잭션 격리**(drizzle 로거로 실제 `BEGIN`에 `read only`와 `repeatable read`가 있음을 확인하고 로거 자체의 대조군을 둠, 읽기 전용 트랜잭션이 쓰기 거부, 행 `xmin` 불변), **RR 스냅샷**(풀 프록시로 첫 문장 뒤에 다른 연결이 새 리프를 커밋하거나 경로 메시지를 삭제해도 활성 경로는 처음 스냅샷), **10,000개 사슬**(`listActivePath`·`getChatContextSource` 모두 3000 ms 미만, 길이·순서 확인), **순환·가지**(rho 모양 순환과 형제 가지에서 `CYCLE` 없이 같은 결과), **손상된 `example_dialogs` 5종·`lang` 3종 거부**(새 버전 행을 넣고 세션을 가리키게 함, 유효한 대조군, 풀 정리). `apps/api/test/sessions.http.test.ts`의 가짜 저장소에 `getChatContextSource`(기본 `not_found`)와 `expectUntouched` 항목을 추가했다.

타이밍 단언은 느린 환경에서 흔들릴 수 있도록 경계를 넉넉히 잡았다 (3000 ms, 5000 ms). 측정값(약 10~134 ms, 62 ms)은 [LLM·모델](design/LLM_AND_MODELS.md#구현-현황-m1-i5-as-built)과 [데이터 모델](DATA_MODEL.md#채팅-컨텍스트-읽기-m1-i5)에 있다. 토크나이저 일치 통합 테스트(`tokenizer-parity`, `context-builder-tokenizer`)는 캐시가 없으면 건너뛴다.

### M1 I6a에서 추가된 테스트 (2026-11-30)

I6a에서 신규 파일 18개가 늘었다 (105 → 123 파일, 2983 → 3494 테스트). 1회차 122 / 3458, 리뷰 반영(수정 1회) 후 123 / 3493 (+1 파일, +35 테스트), 2회차 LOW 수정 후 최종 123 / 3494 (+1 테스트). 건너뜀 없음.

**신규 테스트 파일**

| 위치 | 내용 |
|---|---|
| `packages/shared/test/chat.test.ts` | 상수, `IdempotencyKeySchema`(7/8/128/129자, 문자 집합, 합쳐진 중복 헤더), 요청·응답 스키마, `generationErrorMessage`, SSE 이벤트 스키마 |
| `packages/adapters/test/ollama-chat.test.ts`, `ollama-chat-stream.test.ts`, `ollama-llm-provider.test.ts`, `llm-chat-error.test.ts` | 요청 본문 빌더, NDJSON 분할(청크·UTF-8 경계), 404/5xx/연결/중단/타임아웃/스트림 중 오류/잘못된 줄/1 MiB 초과 줄/`done` 없음, 사용량 매핑, `listInstalledModels` 오류 매핑 |
| `packages/db/test/integration/chat-repository.int.test.ts` | 전송 트랜잭션: 한 트랜잭션 쓰기, 실패 주입 시 세 테이블에 행 없음(풀 프록시), 멱등 재응답·키 재사용, 20개 동시, 같은 키·다른 세션 경쟁, 리프·모델 재검증, 보이지 않는 대화, 죽은 `streaming` 리프 정리, 부팅 스윕과 `messages_streaming_idx` 사용, 잠금 순서·40P01 반복 |
| `packages/db/test/integration/migrations-upgrade.int.test.ts` | **기존 데이터에 `0004` 적용**: 저널을 잘라 만든 마이그레이션 폴더 사본으로 0003까지 적용 → `complete`/`failed`/`streaming` 행 삽입 → `0004` 적용 → 행 불변, `error_code` 전부 NULL, CHECK 6개(`messages` 4개 + `idempotency_keys` 2개) `convalidated = true`, 부팅 스윕 UPDATE가 `streaming` 행만 건드림, 새 `finish_reason` 제약이 잘못된 값 거부 |
| `apps/api/test/in-memory-generation-buffer.test.ts`, `generation-registry.test.ts`, `generation-runner.test.ts`, `generation-streams.test.ts`, `sse.test.ts`, `generation-log.test.ts`, `llm-request.test.ts` | 버퍼(재생·구독자 상한·퇴거, fake timers), 레지스트리(`beginShutdown`, 종료 후 활성화된 러너 중단), 러너(성공 순서 `persisted` → `done`, 실패 경로, 시작·유휴 타임아웃 fake timers, 구독자와 무관한 실행, 종료·부팅, NUL 제거, `failGeneration` 재시도, 한 줄 로그), SSE 작성(실제 소켓의 베어 Fastify: 헤더, CORS 없음, 404 JSON, 11번째 구독자 429, HEAD, 종료 후 연결 닫힘, fake `setInterval` 하트비트, 종료 중 503), 프레임 포매터, 로그 화이트리스트(sentinel 부재), 요청 매핑 |
| `apps/api/test/chat.http.test.ts` | HTTP 계약(가짜 저장소·가짜 LLM): `Idempotency-Key` 검증, 본문 검증, 세션 404, 멱등 재응답, 접근 제어(403/415/421), `GET /stream`(Last-Event-ID 무시, 두 구독자, 421을 `node:http` 실제 연결로), 종료 중 503, `CONTEXT_OVERFLOW`·`MODEL_NOT_AVAILABLE` |
| `apps/api/test/integration/chat.int.test.ts` | 실제 DB + `FakeLlmProvider` 종단 간: 202와 쓰기, 롤백, 멱등 재응답·20개 동시 HTTP, 생성 중 새 전송(409), 리프·모델 재검증, 컨텍스트 계약(`chatCalls`가 같은 스냅샷의 `buildChatContext`와 deep-equal), SSE, 실패·제한 시간(실제 1초 env), 연결 종료가 생성을 중단하지 않음, 재시작·부팅 스윕, 로그에 숫자·ID·열거값만(요청 로그의 키 값 `[REDACTED]`), 종료 중 503, **읽지 않는 raw 소켓 SSE 클라이언트가 있어도 `app.close()`가 5초 안에 끝남**, NUL 토큰, 실패 저장 재시도 |
| `apps/api/test/integration/chat-ollama-stub.int.test.ts` | 실제 어댑터 + `OllamaStub`: 기록된 Ollama 본문(`messages[]`만, `prompt`/`raw`/`template`/`system`/`keep_alive` 없음), 사용량 → DB, 실패 모드(연결 거부, 404 미설치 모델, 스트림 중 오류, 잘못된 줄, `done` 없음, 응답 없음 → 타임아웃, 정지 → 타임아웃과 부분 저장, 복구), NUL 토큰 |
| `apps/api/test/integration/chat-context-timing.int.test.ts` | **AC21 측정** (아래 시간 측정 참고): 활성 경로 2,000·10,000개, 휴리스틱·실제 Qwen3 토크나이저(캐시가 있을 때) 각각 25회 측정 |

**기존 파일 변경 (의도된 계약 변경)**: `shared/test/sessions.test.ts`(`?before`/`?limit` 허용으로 의미 교체, `nextBefore`·`finishReason`·`errorCode`), `settings.test.ts`(에러 코드 7개 추가), `adapters/test/env.test.ts`(환경 변수 3개 기본값·범위, 상한 300000과 300001 거부), `testing/test/infra-config.test.ts`(`.env.example` 값·범위가 `env.ts`와 일치, 이름이 자격 증명처럼 보이지 않음. 자격 증명 휴리스틱은 완화하지 않았다), `db/test/migration-files.test.ts`(저널 5개, `0004` 스냅샷·expand 전용 SQL, CHECK 값 목록 = `GENERATION_ERROR_CODES`/`FINISH_REASONS`), `migrations.int`(27개 테이블, CHECK `convalidated`), `cli.int`, `constraints.int`(`0004` 제약), `session-repository.int`(`listActivePath`가 페이지를 반환하도록, 새 `listActivePath 페이지` 블록, `nullif` 미리보기, 10,000개 사슬 페이지 순회), `apps/api/test/sessions.http.test.ts`, `integration/sessions.int.test.ts`, `http-errors.test.ts`(503 → `SERVICE_UNAVAILABLE`), `core/test/ports.test-d.ts`(포트 18개 유지).

**새 테스트 도구**

- **`OllamaStub` `/api/chat` 모드** (`packages/testing/src/ollama-stub.ts`): `chat-ok`(줄 지연, 마지막 줄에 `done_reason`/`prompt_eval_count`/`prompt_eval_cached_count`/`eval_count`와 ns 단위 duration, `ok` 모드도 chat을 제공), `chat-missing-model`(404 + JSON 본문, 어댑터는 본문을 읽지 않는다), `chat-error-midstream`(`{"error":...}` 줄), `chat-invalid-line`, `chat-no-done`, `chat-hang`(응답 없음), `chat-stall`(일부 토큰 후 정지), `setChatOptions`, 요청 본문 기록 `chatBodies`.
- **`FakeLlmProvider`** (`packages/testing/src/fake-llm-provider.ts`): 기본 사용량에 `promptCachedTokens: null`, 스크립트 옵션 `gate`(첫 토큰 전에 보류, abort 인식)와 `holdAfterTokens`. 분류된 실패는 `new LlmChatError({ kind: 'connection' })`처럼 던지고 일반 `Error`는 `internal`로 분류된다.
- **풀 프록시 주입** (`packages/db/test/integration/support.ts`의 `interceptPoolQueries`, `apps/api/test/chat-support.ts`의 `interceptTransactions`): 쿼리를 가로채 실패를 주입하거나(두 번째 `INSERT INTO "messages"` 실패 → 세 테이블 행 없음) 다른 연결로 `active_leaf_id`를 바꾼다 (AC8 재검증).
- **`openSse` 헬퍼** (`apps/api/test/chat-support.ts`): 실제 `listen` 포트에 `node:http`로 연결해 SSE 프레임을 파싱한다. Node `fetch`는 `Host`를 덮어쓰지 못하므로 421 케이스에도 `node:http`를 쓴다. `API_PORT`를 그 포트로 설정해 Host 허용 목록을 통과시킨다. 같은 파일에 `createChatApp`, 가짜 저장소·LLM, 로그 캡처가 있고 `chat-int-support.ts`는 통합 드라이버다.
- **타이머**: 시작·유휴·하트비트·버퍼 퇴거는 fake timers로, 종단 간은 env 최솟값(1000 ms)으로 검증한다. 시작 타이머는 러너 시작 시 켜지고 유휴 타이머는 청크마다 다시 켜진다.

**시간 측정 (AC21, 활성 경로 읽기 + 빌드의 p95, 3회 워밍업 뒤 25회)**: [기능 기록](features/2026-11-30-m1-chat-streaming-api.md#ac21-측정)에 표가 있다. 가장 큰 p95는 69 ms(실제 토크나이저, 10,000개)로 200 ms 임계값보다 작다. 테스트는 5초 상한만 단언하고 수치는 `console.info`(`AC21 [...]`)로 출력하며 200 ms를 넘으면 경고만 한다. 페이지네이션 10,000개 사슬 테스트는 각 쪽 3000 ms 미만을 단언한다.

**알려진 공백**: 느린 SSE 독자의 실제 소켓 배압(`writeWithBackpressure`는 가짜 writable로만 검증), 퇴거 뒤 404와 다른 소유자 격리의 종단 간(버퍼 수준만, 60초 대기가 필요), DB가 죽은 상태의 전체 앱 부팅 스윕(러너 수준만), 다중 인스턴스(단일 인스턴스 가정), 웹 AC22~AC36은 I6b에서 다룬다 (위 "M1 I6b에서 추가된 테스트").

### M1 I6b에서 추가된 테스트 (2026-11-30)

I6b에서 웹 테스트가 늘었다 (123 → 131 파일, 3494 → 3719 테스트). 1회차 130 / 3686(웹 28 파일 / 794), 수정 반영 후 최종 131 / 3719(웹 29 파일 / 827). 건너뜀 없음. 프로덕션 결함은 발견되지 않았다.

**신규 테스트 파일 (`apps/web/test`)**

| 위치 | 내용 |
|---|---|
| `sse.test.ts` (34) | SSE 파서: CRLF/LF/CR(청크 사이 분할 포함), UTF-8 바이트 분할, 주석·`retry`·알 수 없는 필드 무시, 여러 줄 `data`, 종료되지 않은 꼬리 버림, 중단·조기 종료 시 리더 취소 |
| `chat-api.test.ts` (28) | `sendMessage`(헤더·본문 모양, 2xx 아님 → `ApiClientError`, 스키마 오류), `openGenerationStream`(알 수 없는 이벤트 건너뜀, 잘못된 JSON·스키마 불일치, 읽기 실패, 중단) |
| `composer-keys.test.ts` (10 + 8) | `shouldSubmit`(Enter, Shift+Enter, `isComposing`, `keyCode 229`, 터치 포인터, `matchMedia` 없음), `legacyKeyCode`(숫자는 그대로, 숫자가 아니면 0) |
| `message-bubble.test.tsx` (25) | 상태별 렌더링(complete, streaming, failed 5개 코드, cancelled, blocked), D13 안내, 길이 안내, `MESSAGE_STATUSES` 전체와 5개 고정 |
| `chat-composer.test.tsx` (40) | 입력창·`aria-disabled`, 한 번만 전송과 멱등 키 재사용 규칙, 전송 응답 오류(409/422/400/404), 클라이언트 검증, 미설치 모델 차단, 키 입력 |
| `chat-streaming.test.tsx` (35) | 전송 직후·토큰 진행, 스트리밍 중 보내기 비활성, D13 안내, 완료 안내·포커스, 실패·종료 이벤트, 새로고침 뒤 붙기(2회 실패 포기 포함), 자동 스크롤 |
| `session-messages-paging.test.tsx` (12) | 최신 50개, `?before=` 요청, 더 보기 버튼, 새로 읽기 뒤 중복 없음, 스크롤 앵커, 실패 알림 |
| `chat-round1.test.tsx` (25) | 리뷰 1라운드 회귀: StrictMode 단일 스트림(CR-7), 더 보기와 새로 읽기 경쟁(CR-1), 완료 재낭독·409 경고 정리(CR-2), 마지막 페이지 포커스·"대화의 처음입니다"(CR-3), POST 중 언마운트(CR-4), 붙은 뒤 POST 응답(CR-5), 포기 뒤 전송 허용·409 리셋(CR-6) |

**기존 파일 변경 (의도된 계약 변경)**: `support.tsx`(`makeSessionMessage`가 `finishReason: null`/`errorCode: null`, 메시지 스텁이 I6a 계약의 `before`/`limit`/`nextBefore`를 따르고 모르는 `before`는 404), `session-page.test.tsx`(전송 불가 문구 대신 입력창 단언, 제목 입력 질의는 이름 `'대화 제목'`, 목록 이름 `'메시지 목록'`, 모델 상태는 `modelStatus()` 헬퍼로: 페이지에 둘째 polite 영역이 생김), `client.test.ts`(`sendJson` `headers` 옵션, `openEventStream`), `packages/shared/test/sessions.test.ts`(누락 시 null 기본값 테스트를 **누락 거부** 테스트로 교체).

**새 테스트 도구**

- **`apps/web/test/chat-support.tsx`** (테스트 파일 아님): SSE 프레임 만들기, 제어 가능한 스트림(`ReadableStream`으로 프레임을 원하는 시점·바이트 경계에서 밀어 넣고 닫기·오류 내기), 가짜 전송·스트림 백엔드, `openChat`(`strictMode`, `seed` 옵션), 스크롤 지표 스텁, `latestPageResponse`/`isLatestPageRequest`.
- **`renderAppAt`** (`support.tsx`): 세 번째 인수 `{ strictMode, seed }`. `strictMode`는 `StrictMode`로 감싸 이중 마운트를 재현하고, `seed`는 렌더 직전에 쿼리 캐시를 채운다 (마운트 시점에 이미 스트리밍 리프가 있는 경우).
- jsdom에는 `matchMedia`가 없다: 터치 시험은 `window.matchMedia`를 `(pointer: coarse)` 일치로 스텁한다. IME는 `keyDown`에 `isComposing: true` 또는 `keyCode: 229`.

**알려진 공백**: axe, 375px 레이아웃, 개발 서버 프록시 경유 실제 SSE는 브라우저 QA 전용이다 (저장소에 axe 의존성 없음, 추가하지 않음). 실제 IME·터치 기기, 새로 읽기 실패 뒤 합성 사용자 말풍선 유지(알려진 트레이드오프)는 단언하지 않았다. 변이 검사에서 효과가 관찰되지 않아 미검출인 두 건: `loadOlder`의 `isFetching` 가드(버튼 `aria-disabled` 가드 뒤에 있어 프로그램 호출로만 도달), CR-5의 `runId` 재사용(방어 코드).

### 정적 인프라 테스트 (M0 보강)

`packages/testing/test/infra-config.test.ts`는 설정 파일을 직접 읽어 보안 불변식을 지킨다: `server.allowedHosts: true` 금지(DNS rebinding 방어), Vite 프록시 `changeOrigin: false`, kafka-ui의 `tools` 프로필·`restart: "no"`, `.gitignore`의 `/data/`와 비밀·초안 경로(`git check-ignore` 케이스), `.github/` 템플릿 구조·기본 브랜치 선언·상대 링크 금지, `.github/`·`SECURITY.md`·`CLAUDE.md`의 개인 정보 스캔, Makefile(`make -n`)의 `PROMPT` 처리. `packages/db/test/migration-files.test.ts`는 `0000`~`0002` 순서·저널·스냅샷과 `characters_current_version_id_idx` 유지 등을 검사한다. 스키마와 마이그레이션 일치는 `make db-drift`로 별도 확인한다.

### 마일스톤별 필수 테스트 (완료 기준)

- M0 (완료): typecheck·lint·test 통과, `/health` 정상, 브라우저 QA 통과
- M0 보강 (완료): 위 + `make db-drift` 통과, 코드/보안/DB 리뷰 차단 항목 없음
- 후속: `client.int.test.ts`의 ALTER ROLE을 `IN DATABASE lcc_test`로 한정 (LOW)
- M1: **클라이언트 연결 종료 시 AbortController로 Ollama 스트림까지 끊기는지** 통합 테스트 (필수, **I7로 이월**: I6a는 반대 동작인 "연결이 끊겨도 생성이 완료·저장됨"을 `chat.int`에서 검증한다. [ADR-023](DECISIONS.md)은 "구독자 0 + 유예 시간 → 중단 + `cancelled` 부분 저장"으로 구체화되어 I7에서 구현된다), 취소·재개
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

### M1 캐릭터 편집기 (M1 I3, 재사용 가능)

사전 조건: `make dev` (api + web + Postgres 기동, `make migrate && make seed` 완료). 정확한 토큰 수를 보려면 `make tokenizers`를 먼저 실행한다 (없으면 "(대략적인 추정)"). `http://127.0.0.1:5173/`.

1. **홈 그리드**: 캐릭터가 없으면 빈 상태 "아직 캐릭터가 없습니다"와 "캐릭터 만들기" 링크. 있으면 카드(이름 링크, 설명 앞부분 또는 "설명이 없습니다.")가 375px에서 1열, 768px 이상에서 2열이고 가로 스크롤이 없다. API 오류 시 "캐릭터 목록을 불러오지 못했습니다."와 "다시 시도".
2. **생성**: `/characters/new`에서 이름만 입력해 저장하면 상세로 이동해 "저장했습니다"가 한 번만 나온다 (새로고침·뒤로 가기에서 재생되지 않음). 이름을 비우면 필드 오류와 첫 오류 포커스. 언어 라디오는 한국어(기본)/English/日本語. "고급"은 접혀 있고 시스템 프롬프트·대화 기록 뒤 지시가 있다.
3. **목록 필드**: "대체 인사 추가"/"예시 대화 추가", 항목 "대체 인사 N 삭제"(1부터), 추가 후 새 텍스트 영역 포커스, 삭제 후 다음→이전→추가 버튼 순 포커스, 최대(20/30)에서 추가 버튼 `aria-disabled`와 이유 문구. 공백만 있는 항목은 저장 시 해당 항목 오류.
4. **토큰 추정**: 입력 후 300 ms 뒤 "예상 토큰 N / 3,000 (Qwen/Qwen3-8B 기준)". 대상 필드가 비면 요청 없이 0. 3,000 초과 시 `aria-live` polite 경고가 나오고 저장은 가능하다. 파일이 없으면 "(대략적인 추정)".
5. **편집·저장**: 편집 화면에서 내용이 바뀔 때만 저장 버튼이 활성화된다. 저장 중 `aria-disabled`/`aria-busy`와 "저장 중…", 포커스 유지, 요청 1회. 이름만 바꾸면 `PATCH`만, 내용도 바꾸면 `POST versions` 후 필요 시 `PATCH`.
6. **409 충돌**: 탭 두 개에서 같은 캐릭터를 편집해 한쪽을 저장한 뒤 다른 쪽을 저장하면 "다른 곳에서 이 캐릭터가 먼저 저장되었습니다. 입력한 내용은 그대로 있습니다."가 나오고 입력은 유지된다. "최신 버전 불러오기" → 확인 대화상자 → 최신 값으로 초기화.
7. **저장하지 않은 변경 이탈**: 변경 후 링크 이동 시 "저장하지 않은 변경 사항" 대화상자 ("나가기"/"계속 편집"). 탭 닫기에는 브라우저 `beforeunload` 확인. 저장 뒤 이동은 차단하지 않는다.
8. **삭제**: 상세에서 "캐릭터 삭제" → 대화상자(이름, 대화 수 문구) → 삭제하면 `/`로 이동해 "삭제했습니다" 상태, 포커스가 "캐릭터" 제목으로. 다른 탭의 오래된 상세·편집은 "캐릭터를 찾을 수 없습니다" + "홈으로 이동"(전역 404 아님), 저장 시 "이 캐릭터는 삭제되었습니다.".
9. **접근성**: axe 위반 0 (라이트·다크), 오류 문구 대비 라이트 7.65:1 이상 / 다크 8.37:1 이상 (`--destructive-text`), 포커스 링, 키보드만으로 전체 흐름.
10. **API 직접 확인(`curl`, `Origin` 필요)**: `POST /api/characters/<id>/versions`에 틀린 `baseVersionNo`는 409, 빈 PATCH 본문은 400, 4 MiB 초과 본문은 413.

I3 QA에서 브라우저로 확인하지 못한 항목: 삭제 대화상자의 "대화 N개"(N>0)는 대화를 만들 수 없어 실행하지 못했다 (I4 이후 확인). 375px은 1회차에 iframe으로 확인했고 2회차 회귀는 500px까지만 부분 확인했다.

### M1 대화·모델 선택 (M1 I4, 재사용 가능)

사전 조건: `make dev` (api + web + Postgres 기동, `make migrate && make seed` 완료), 캐릭터와(선택) 페르소나가 있어야 한다. Ollama는 꺼져 있어도 생성·변경이 가능하다 (모델 설치 여부 표시만 달라짐). `http://127.0.0.1:5173/`.

1. **새 대화 대화상자**: 캐릭터 상세의 "새 대화" → 대화상자(이름 "새 대화"), 초점이 안으로 이동. 페르소나(기본 페르소나 미리 선택, "페르소나 없음" 선택 가능), 모델(`defaults.chat`이 "(기본)", 알려진 미설치는 "(미설치)" 비활성 + `ollama pull` 안내), "첫 인사"(첫 인사 + 대체 인사, 긴 미리보기는 "전체 보기"/"접기"). "취소"·Esc로 닫으면 포커스가 "새 대화" 버튼으로 돌아온다.
2. **시작은 한 번만**: "대화 시작"을 연타해도 `POST /api/sessions`는 1회. 요청 중 버튼이 `aria-disabled`/`aria-busy`이고 Esc·취소가 막힌다. 성공하면 `/sessions/<id>`로 이동한다.
3. **Ollama 중지** (`/api/models` down): 대화상자에 "Ollama에 연결할 수 없어 설치 여부를 확인하지 못했습니다" 경고, 모든 chat 모델이 활성화되고 대화 생성이 된다. 모델 목록 로딩·실패 중에는 모델 선택이 비활성화되고 안내 문구가 `aria-describedby`로 연결된다.
4. **대화 화면**: 제목(`h2`, 기본 제목 "<캐릭터 이름> · <일시>"), "제목 수정"(Enter/저장, Esc/취소, 변경 없으면 요청 없음, 80자 초과 오류), 캐릭터 이름 링크, 페르소나 이름 또는 "페르소나 없음", 모델 선택(변경 즉시 저장, polite 안내 "다음 응답부터 <모델>을 사용합니다", 실패 시 되돌림과 오류). **제목 저장 중 모델을 바꿔도 두 변경이 모두 보존된다**(직렬화). 첫 인사가 말풍선으로 줄바꿈과 함께 텍스트로만 표시되고 `{{char}}`/`{{user}}`가 현재 이름으로 치환된다 (페르소나가 없으면 "사용자"/"User"). 입력창은 없고 "메시지 전송은 아직 지원되지 않습니다"가 보인다.
5. **삭제**: "대화 삭제" → 확인 대화상자(표시 제목) → 삭제하면 홈으로 이동해 "삭제했습니다" 안내. 다른 탭에서 이미 지운 대화를 지우면 "이미 삭제된 대화입니다." 안내.
6. **목록**: 홈 "최근 대화"(최근 20개, 로딩·오류+"다시 시도"·"아직 대화가 없습니다.", 제목·캐릭터 이름·미리보기(치환 후 120자)·시각)와 캐릭터 상세 "이 캐릭터와의 대화". 정렬은 최근 활동순.
7. **삭제 대화상자의 대화 수 (I2·I3에서 이월)**: 캐릭터 삭제 대화상자의 "이 캐릭터와의 대화 N개도 함께 숨겨집니다.", 페르소나 삭제 대화상자의 "이 페르소나를 쓰는 대화 N개는 페르소나 없이 계속됩니다", 설정의 페르소나 목록 "대화 N개"(N>0)를 확인하고, 대화·캐릭터 삭제 뒤 개수가 맞는지 본다. 삭제된 페르소나를 쓰던 대화는 "페르소나 없음"으로 표시되고 계속 쓸 수 있다.
8. **오류 처리**: 대화상자에서 시작하는 동안 캐릭터가 삭제되면 404("이 캐릭터는 삭제되었습니다."), 다른 탭에서 새 버전을 발행해 409(최신 정보 다시 불러오기), 페르소나 삭제 404 → 선택 초기화.
9. **접근성·반응형**: axe 위반 0 (라이트·다크), 콘솔 오류 없음, 375px에서 가로 스크롤 없음, 키보드만으로 전체 흐름.
10. **API 직접 확인(`curl`, `Origin` 필요)**: `PATCH /api/sessions/<id>`에 `{"personaId": null}`·`{"rerankMode": "on"}`는 400, `GET /api/sessions/<id>/messages?before=x`는 400, 존재하지 않는 `modelProfileId`는 400.

### M1 채팅 화면 (M1 I6b, 재사용 가능)

사전 조건: `make dev`(api + web + Postgres, `make migrate && make seed` 완료, **마이그레이션 `0004` 적용**), 캐릭터 하나와 Ollama에 설치된 채팅 모델. 개발 서버 `http://127.0.0.1:5173`(프록시 경유)로 확인한다. 값은 예시이며 실제 대화 내용을 기록에 남기지 않는다.

1. **기본 전송과 스트리밍 (S1, AC22~AC27)**: "메시지" 입력창과 "보내기" 확인(빈 입력이면 `aria-disabled`). 전송하면 입력창이 비워지고 사용자 말풍선과 "응답을 생성하는 중…" 조수 말풍선(`aria-busy`)이 나온다. 개발 서버 프록시 경유로 **중간 상태 2개 이상**이 보이는지, 완료 시 "응답이 완료되었습니다" 안내가 한 번, 포커스가 입력창에 남는지, 새로고침 뒤 내용이 같은지 확인한다.
2. **스트리밍 중 (AC25, AC32)**: 보내기가 `aria-disabled`이고 사유("응답이 끝날 때까지 기다려 주세요.")가 연결되며 입력창은 편집 가능. 바닥에 있을 때만 자동 스크롤, 위로 올리면 따라가지 않는다.
3. **새로고침 중 재연결 (S9, AC30)**: 응답 도중 새로고침 → 같은 응답에 다시 붙어 중복 없이 전체 텍스트가 나온다. 새로고침 뒤에는 D13 안내가 없다.
4. **다른 탭에서 전송 (S3, AC29)**: 탭 A가 스트리밍 중일 때 탭 B에서 전송 → 409 문구 "다른 창에서 응답을 만들고 있습니다. 완료된 뒤 다시 보내 주세요.", 입력은 유지, 진행 중인 응답에 붙는다. 완료되면 경고가 사라지고 안내가 낭독된다 (F1 회귀).
5. **D13 안내 (S4, AC26)**: 긴 기록으로 제외가 생기면 그 응답 말풍선에만 "오래된 대화 일부가 문맥에서 제외되었습니다"(`role="status"`). 다음 전송 뒤에는 사라진다.
6. **실패 (S6, AC28)**: Ollama 중지 후 전송 → 사용자 말풍선은 남고 실패 말풍선(코드별 한국어 문구, 부분 텍스트)이 나오며 다음 전송이 가능하다. 미설치 모델이면 보내기가 비활성화되고 `ollama pull` 안내가 나온다 (S7, AC33).
7. **이전 메시지 더 보기 (S12, AC31)**: 50개 넘는 대화에서 버튼이 50개씩 불러오고 스크롤 위치를 유지한다. 마지막 페이지에서 버튼이 "대화의 처음입니다"로 바뀌고 포커스가 `body`가 아니라 새로 읽은 가장 오래된 메시지에 있다 (F2 회귀).
8. **키 입력 (AC34)**: Enter 전송, Shift+Enter 줄바꿈. 한글 IME 조합 중 Enter는 전송하지 않는다 (**실제 IME·터치는 아직 미검증**).
9. **접근성·반응형 (S13, AC36)**: 375px·1280px에서 가로 스크롤 없음, 키보드만으로 전체 흐름, axe 위반 0 (라이트·다크, 스트리밍 중과 "대화의 처음입니다" 상태 포함), 콘솔 오류 없음.
10. **수치 기록**: 연속 전송 두 번의 `prompt_eval_count`·`prompt_eval_cached_count`는 숫자만 기록한다 (프롬프트 본문은 남기지 않는다). I6b QA 결과: `prompt_eval_count`는 캐시된 토큰을 포함, 실제/추정 비율(`prompt_eval_count` ÷ 추정치) 0.88~0.99, 즉 추정치가 실제보다 1~12% 많다, 약 14.7k 토큰 프롬프트의 첫 토큰이 약 101 s.

### 후보 (M1 이후)

~~스트리밍 채팅(I6b)~~ 구현됨 (위 "M1 채팅 화면") → 취소/재개(I7, 중지 버튼·`cancelled` 렌더링의 브라우저 확인 포함) → 재생성/분기 전환 → 아바타 생성.

## 테스트 계정

계정 기능 없음. 고정 `local` 사용자를 `make seed`로 시드한다 (`LOCAL_USER_ID`, `display_name = 'local'`, 멱등). 로그인 절차와 비밀번호는 없다.

## 불안정 테스트

- `ensure-topics` 통합 테스트: 간헐 실패가 있었고, 시간 제한이 있는 `vi.waitFor`로 수정함 (M0 수정 사이클 1, 현재 안정).
- 알려진 불안정 테스트 없음. 통합 테스트는 Docker 메모리(약 4GB)에 민감하므로 다른 컨테이너 때문에 시작 타임아웃이 날 수 있다.
