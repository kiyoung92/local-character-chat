# M0 기반

최종 수정: 2026-11-29

## 개요

상태: 완료 (구현·검증·커밋 완료). 후속: "M0 보강" (리뷰 개선 적용, 재검증, 완료) → 공개 저장소 전환 보강 → M1.

모노레포와 개발 인프라, 엄격한 타입/린트 환경, 기본 골격을 만드는 첫 마일스톤.

## 요구사항

범위:
- 모노레포 (pnpm workspace), 엄격 TS/ESLint ([타입 안정성 정책](../design/TYPE_SAFETY.md))
- docker compose (postgres/kafka/kafka-ui, 프로젝트 이름 `lcc`)
- Drizzle 스키마·마이그레이션 ([데이터 모델](../DATA_MODEL.md))
- env/설정 zod 검증, `config/models.yaml` 로더
- api/worker/web 골격
- `/api/health` (Postgres·Kafka·Ollama) ([API 명세](../API.md))
- Fake 어댑터 (`packages/testing`)
- Makefile, lefthook
- 테마 토글 (시스템/라이트/다크, 설계 §23, [ADR-012](../DECISIONS.md))

완료 기준 (승인된 입력):
- `make setup && make dev` 동작
- `/health` 정상
- typecheck·lint·test 통과

비범위(M0): 채팅·캐릭터 CRUD, outbox/consumer, 이미지 생성 실행(CLI 수동 테스트만), 리랭커 구현, E2E.

## 구현 계획

솔루션 플래너 계획이 M0의 기준이다. 플래그: **보안 리뷰 required**, **DB 리뷰 required**, **QA required**.

### 핵심 설계 결정 요약

- **빌드/모듈**: 모든 패키지 ESM, 패키지명 `@lcc/{shared,core,db,adapters,testing,api,worker,web}`. 패키지별 `tsconfig.build.json`(composite) + `tsconfig.json`(noEmit), 루트 솔루션 파일. Nest는 tsc 산출물로만 실행, Vitest는 `unplugin-swc`. 의존 방향은 ESLint로 강제 ([아키텍처](../ARCHITECTURE.md)).
- **env**: dotenv 없이 `parseEnv`로 루트 `.env` 로드, 값은 에러에 노출하지 않음.
- **docker compose**: `name: lcc`, 포트 전부 `127.0.0.1` 바인딩, `mem_limit`, Kafka `KAFKA_AUTO_CREATE_TOPICS_ENABLE=false` (토픽은 `make topics`만).
- **설정 파일**: `config/models.yaml`(chat/embed/image 프로파일 판별 유니온), `config/topics.yaml`(7개 토픽 × base/retry.30s/retry.5m/dlq = 28개). zod 스키마는 `@lcc/shared`, 로더는 `@lcc/adapters`.
- **DB**: Drizzle + pg, 26개 테이블, enum은 text+CHECK ([ADR-015](../DECISIONS.md)), `messages.id` 앱이 UUIDv7 제공, 메시지 범위 컬럼은 FK 아님. 마이그레이션은 `0000_extensions`(custom) → `0001_init`. 앱은 자동 마이그레이션하지 않음.
- **포트**: `@lcc/core`에 인터페이스 18개 (모든 I/O에 `AbortSignal`, `Result` 반환, readonly).
- **api**: `GET /api/health` (200 ok/degraded, 503 down), `ZodValidationPipe`/`ZodResponseInterceptor`/`ApiExceptionFilter`, CORS 없음(Vite 프록시).
- **worker**: standalone context, 부팅 점검, 하트비트, 시그널 종료, CLI(`create-topics`, `image-test`).
- **web**: 상태 페이지 한 장, UI 라이브러리 없이 일반 CSS, 한국어 문구.
- **테스트 배치**: `test/**/*.test.ts`, `test/integration/**/*.int.test.ts`, `*.test-d.ts`, 웹 `*.test.tsx` ([테스트 전략](../TESTING.md)).
- **의존성 고정**: 정확한 버전, pnpm 11 `allowBuilds` 허용 목록 ([프로젝트 컨텍스트](../PROJECT_CONTEXT.md)).

### 해석된 버전

TypeScript 6.0.3, typescript-eslint 8.74.0, ESLint 10.16.0, NestJS 12.6.3 (ESM) + Fastify 5.12.8, nestjs-pino 5.3.2 / pino 10.4.0, zod 4.6.7, drizzle-orm 0.45.4 / drizzle-kit 0.31.11, pg 8.23.1, `@confluentinc/kafka-javascript` 1.11.0, React 19.3.1, Vite 8.4.0, `@vitejs/plugin-react` 6.3.0, TanStack Query 5.108.4, Vitest 5.1.2, unplugin-swc 2.0.0, testcontainers 12.2.2, concurrently 10, lefthook 2.2.4. 이미지: `pgvector/pgvector:0.8.7-pg16`, `apache/kafka:4.4.0`, `ghcr.io/kafbat/kafka-ui:v1.5.1`. 테스트 Kafka 이미지 `confluentinc/cp-kafka:8.4.1` ([ADR-013](../DECISIONS.md)). Python 3.12.13 + mflux 0.24.0 (`uv.lock`).

계획의 대상 버전(예: NestJS 11, Vitest 4)에서 실제 해석 버전이 달라졌다. 계획은 구현 시점의 최신 안정 버전을 쓰도록 했다.

## 구현 내역

변경 요약 (전체 파일 목록은 저장소 참고):

- **루트**: `package.json`, `pnpm-workspace.yaml`, `tsconfig.*`, `eslint.config.ts`, `vitest.config.ts`, `Makefile`, `docker-compose.yml`, `lefthook.yml`, `.env.example`, `.gitignore`, `config/{models,topics}.yaml`, `tools/image-gen/{pyproject.toml,uv.lock,.python-version}`.
- **`packages/shared`**: 브랜드 ID, enum 배열, `Result`/`assertNever`, 이벤트 envelope(`defineEvent`/`createEnvelope`), health/ApiError DTO, 설정 스키마, models/topics yaml 스키마.
- **`packages/core`**: 포트 인터페이스 18개 + 오류 타입.
- **`packages/db`**: 스키마 26 테이블, `createDbClient`, `runMigrations`, `seedLocalUser`, migrate/seed CLI, 마이그레이션 2개.
- **`packages/adapters`**: env 스키마, `.env` 로더, YAML 로더, Ollama HTTP 클라이언트, Kafka 팩토리, `ensureTopics`, root logger, `withTimeout`.
- **`packages/testing`**: `FakeLlmProvider`, `OllamaStub`, 컨테이너 헬퍼, 프로세스 헬퍼.
- **`apps/api`**: health 모듈과 프로브 6종, 공통 파이프/인터셉터/예외 필터, env/DB/Kafka 모듈.
- **`apps/worker`**: 라이프사이클 서비스, `create-topics`, `image-test` CLI.
- **`apps/web`**: 상태 페이지, API 클라이언트, 테마(`theme.ts`, `useTheme.ts`, `ThemeToggle.tsx`, `index.html` 인라인 스크립트).

API 변경: `GET /api/health` 신규 ([API 명세](../API.md)). 데이터 변경: 마이그레이션 `0000_extensions`, `0001_init` ([데이터 모델](../DATA_MODEL.md)).

계획 대비 변경:
- `outbox.created_at` 유지 (설계 §11 우선, 계획 D8의 "없음"과 다름).
- api 종료는 `enableShutdownHooks` 대신 명시적 SIGTERM/SIGINT 핸들러 ([ADR-014](../DECISIONS.md)).
- 테스트 Kafka 이미지가 compose와 다름 ([ADR-013](../DECISIONS.md)).
- `pnpm-workspace.yaml`에 `verifyDepsBeforeRun: warn` 추가.
- 설계 §23(테마)이 M0 범위에 추가되어 구현됨.

## 검증 이력

### 1회차

- test-engineer: `make typecheck`, `make lint` 통과, `make test` 통과. 이후 최종 상태 기준 **49 파일 / 712 테스트 통과** (단위, 타입, testcontainers 통합, dist 스모크).
- qa-engineer: **`Not ready`**. 지적 2건
  1. 테마 토글의 포커스 링이 보이지 않음 (키보드 접근성).
  2. 갱신 실패 시 이전(stale) 데이터가 최신 상태처럼 보임.

### 수정 사이클 1

- 웹: 토글 포커스 링 가시화, stale 데이터를 최신처럼 보이지 않도록 표시 수정.
- api: SIGTERM/SIGINT 명시 핸들러로 종료 코드 0, `enableShutdownHooks` 제거 ([ADR-014](../DECISIONS.md)).
- api/Kafka 프로브: Kafka 중지 후 첫 체크가 `TIMEOUT`으로 분류되도록 수정.
- worker: Kafka 도달 불가 시 종료까지 약 10.8초 (`authenticationTimeout: 0`).
- `pnpm-workspace.yaml`: `verifyDepsBeforeRun: warn`.
- 테스트: `ensure-topics` 통합 테스트의 간헐 실패를 시간 제한이 있는 `vi.waitFor`로 수정.

### 2회차 (수정 사이클 1 이후 재검증)

- test-engineer: `make typecheck` / `make lint` 통과, `make test` 49 파일 / 712 테스트 통과.
- qa-engineer: **`QA passed`**.
- code-reviewer: **`No blocking findings`**
- security-reviewer: **`No security blockers`** (LOW 3건, 아래 후속 작업)
- db-reviewer: **`No DB blockers`** (MEDIUM/LOW 권고, 아래 후속 작업)
- 디버거: 사용하지 않음 (동일 실패 2회 연속 없음). 수정 사이클 총 1회 (한도 5회).

### 인수 기준 증거 요약

| 기준 (계획 AC) | 증거 |
|---|---|
| AC3 마이그레이션 | `migrations.int.test.ts`(확장, 테이블 26개, 인덱스 정의, 2회 실행 멱등), `constraints.int.test.ts`, `cli.int.test.ts` |
| AC4 시드 | `seed.int.test.ts` (2회 실행 후 1행) |
| AC5 토픽 | `ensure-topics.test.ts`, `ensure-topics.int.test.ts`, `topics-cli.int.test.ts` |
| AC7~AC10 헬스 | `health.int.test.ts` (정상/Ollama 장애/Kafka 장애/Postgres 장애), `health.service.test.ts`, `api-dist-smoke.int.test.ts` |
| AC11 웹 | `status-page.test.tsx`, `app.test.tsx`, `client.test.ts` + 브라우저 QA (`QA passed`) |
| AC12 worker | `worker-lifecycle.test.ts`, `worker-boot.int.test.ts` |
| AC13/AC14 env·설정 | `env.test.ts`, `models-config.test.ts`, `topics-config.test.ts`, `startup-validation.int.test.ts` |
| AC15/AC16 정적 검사 | `make typecheck`, `make lint` 통과 (저장소에 억제 주석·`any` 없음) |
| AC17 `make test` | 통과 (49 파일 / 712 테스트) |
| AC18/AC19 타입·포트 | `*.test-d.ts`, `fake-llm-provider.test.ts`, `architecture.test.ts` |
| AC20 파이프/필터 | `zod-validation.pipe.test.ts`, `http-errors.test.ts` |
| AC23 image-test | `image-test-cli.test.ts` (실제 이미지 생성은 수동·선택) |
| AC24 e2e | `make e2e` 플레이스홀더 |

이번 기록에서 실행 결과를 확인하지 못한 수동 항목(계획의 AC1 `make setup` 2회, AC2 compose 포트·힙 확인, AC6 Ctrl-C 후 고아 프로세스, AC22 git status)은 별도 보고가 없었다.

AC21 (lefthook pre-commit): 검증됨. M0 커밋 시 훅이 실행되어 typecheck와 lint가 통과했다.

> M0 보강으로 위 `make test` 수치는 56 파일 / 1006 테스트로 갱신되었다 ([M0 보강](2026-11-29-m0-hardening.md)).

## 커밋

작업 당시 커밋 메시지는 "M0: 로컬 캐릭터 채팅 기반 구축"이었다. 공개 저장소에는 전체 이력이 **하나의 초기 커밋**으로 합쳐져 게시되었다. M0 / M0 보강 / 공개 준비 단계 구분은 `docs/features`의 기능 기록에만 남아 있다. 이후 보강은 [M0 보강](2026-11-29-m0-hardening.md)에 기록한다.

## 후속 작업

우선순위와 태그는 [프로젝트 현황](../PROJECT_STATUS.md)의 알려진 이슈와 동일하다.

**M0 보강 (처리됨, 상세는 [M0 보강](2026-11-29-m0-hardening.md). 아래는 당시 목록)**
- DB (MEDIUM): FK 인덱스 보강 (`memory_chunks`/`memory_facts`의 `session_id`는 부분 인덱스뿐, `chat_sessions.active_leaf_id`/`summary_watermark_id`), `character_version` 삭제가 고정된 대화를 cascade 삭제하는 문제에 대한 가드 트리거.
- DB (LOW): 같은 세션 부모만 허용하는 복합 FK, pool 서버측 타임아웃, 스키마 drift 검사 타깃, `blob_variants` 자기 참조 CHECK.
- 보안 (LOW): Host 헤더 허용 목록 부재(DNS rebinding으로 `/api/health` 읽기 가능), kafka-ui 인증 없음, `make image-test PROMPT=...`의 make 확장(`$(shell ...)`).
- 코드 리뷰 (LOW): `KafkaProbe` 재연결 미테스트, worker 시작 중 시그널 경쟁, worker 테스트 지원 코드의 `as` 1건, api의 `topics.yaml` 미검증, `ensureTopics`의 `createTopics=false` 경쟁 무시, `.gitignore`의 `data/` 루트 앵커(`/data/`), db CLI의 읽을 수 없는 `.env` 처리 및 Ollama 서버 꺼짐 시 `make setup` 실패.

**이후 마일스톤**
- M1: 메시지 서브트리 삭제는 단일 재귀 `DELETE`. `Idempotency-Key` 저장 테이블(전방 마이그레이션). UI 스택 도입([ADR-011](../DECISIONS.md)).
- M2/M3: outbox/`processed_events` 관련 DB 리뷰어 메모.
- M4: HNSW 필터 검색 지침.
