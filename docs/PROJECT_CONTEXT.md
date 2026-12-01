# 프로젝트 컨텍스트

최종 수정: 2026-11-30

> M0(기반)과 M0 보강이 구현·검증·커밋되었다. 공개 저장소 전환 보강도 완료되었다. 공개 저장소에는 전체 이력이 하나의 초기 커밋으로 게시되었다 (단계 구분은 `docs/features`에만 기록). 이 문서의 명령어·버전·구조는 실제 코드 기준이다. M1은 I1(웹 UI 기반)·I2(변경 요청 가드 + 페르소나)·I3(캐릭터 CRUD)가 병합되었고 I4(세션·모델 선택, 이슈 #9 / PR #10)와 I5(컨텍스트 빌더, 이슈 #11 / PR #12)도 병합되었다. I6은 두 PR로 나누며 I6a(채팅 스트리밍 백엔드·계약, 이슈 #13 / PR #14)는 병합되었고 I6b(웹 채팅 UI)는 검증 완료·PR 게시 대기이다. 다음은 I7(취소·재개). 기억, 이벤트 소비 등 나머지는 아직 설계 단계다.

## 새 세션 시작 가이드

읽는 순서:
1. 이 문서 (`docs/PROJECT_CONTEXT.md`)
2. [프로젝트 현황](PROJECT_STATUS.md) — 현재 마일스톤, 다음 할 일(M1), 알려진 이슈
3. [의사결정 기록](DECISIONS.md) — 왜 이런 선택을 했는지
4. [아키텍처](ARCHITECTURE.md) — 시스템 구성(구현된 부분과 계획 구분), 패키지 의존 방향
5. 작업 영역별 상세 문서
   - [데이터 모델](DATA_MODEL.md)
   - [API 명세](API.md)
   - [이벤트 아키텍처](design/EVENT_ARCHITECTURE.md)
   - [LLM·모델 레지스트리·Context Builder](design/LLM_AND_MODELS.md)
   - [기억 시스템·리랭커](design/MEMORY_SYSTEM.md)
   - [이미지 생성·Blob 저장](design/IMAGE_GENERATION.md)
   - [Character Card](design/CHARACTER_CARD.md)
   - [타입 안정성 정책](design/TYPE_SAFETY.md)
   - [로컬 실행 가이드](design/RUNBOOK.md)
   - [테스트 전략](TESTING.md)
   - [요구사항](REQUIREMENTS.md)

활성 기능 기록:
- [M1 채팅 스트리밍 웹 UI](features/2026-11-30-m1-chat-streaming-web.md) (I6b, 검증 완료·PR 게시 대기)
- [M1 채팅 스트리밍 백엔드·계약](features/2026-11-30-m1-chat-streaming-api.md) (I6a, 병합됨, 이슈 #13 / PR #14)
- [M1 컨텍스트 빌더](features/2026-11-30-m1-context-builder.md) (I5, 병합됨, 이슈 #11 / PR #12)
- [M1 세션·모델 선택](features/2026-11-29-m1-sessions-models.md) (I4, 병합됨)
- [M1 캐릭터 CRUD + 버전 발행 + 편집기](features/2026-11-29-m1-character-crud.md) (I3, 병합됨)
- [M1 변경 요청 가드 + 페르소나](features/2026-11-29-m1-mutation-guard-personas.md) (I2, 병합됨), [M1 웹 UI 기반](features/2026-11-29-m1-web-ui-foundation.md) (I1, 병합됨)
- [M0 기반](features/2026-11-29-m0-foundation.md) (완료)
- [M0 보강](features/2026-11-29-m0-hardening.md) (완료)
- [공개 저장소 전환 보강](features/2026-11-29-public-release-hardening.md) (완료). 다음은 M1 ([프로젝트 현황](PROJECT_STATUS.md)).
- 주의: 기존 로컬 DB 볼륨은 `0001_init` 재작성으로 한 번 리셋해야 한다 ([로컬 실행 가이드](design/RUNBOOK.md)).

## 프로젝트 개요

- **목적**: 크랙(뤼튼) 같은 캐릭터 채팅 서비스를 **로컬 단독 실행**으로 구현한다. 배포는 없지만 설계와 코드 품질은 **프로덕션 수준**을 목표로 한다.
- **프로젝트 경로**: 저장소 루트 (`local-character-chat/`). 이 문서의 경로는 모두 저장소 루트 기준 상대 경로다
- **범위**
  - 로컬 전용 (배포 없음)
  - 계정 기능 없음: 고정 `local` 사용자 1명 시드. 멀티유저 확장에 대비해 모든 소유 테이블에 `owner_id` 유지
  - **1:1 채팅만** 지원 (그룹 채팅은 범위 밖)
  - 캐릭터 여러 개 등록, 목록에서 선택해 대화. 한 캐릭터에 대화방(세션) 여러 개 가능. 기억은 세션 단위로 분리
  - 응답 언어는 캐릭터 버전의 `lang`을 따른다 (요약·사실 추출 언어 동일). 카드 가져오기 시 언어 자동 감지 후 사용자가 확정
- **참고/검증 환경**: Apple M1 Pro, 통합 메모리 16GB, macOS. Docker Desktop 메모리 약 4GB (성능·메모리 예산의 기준 환경이며 필수 사양은 아니다)
- **핵심 기능**: 캐릭터/페르소나 관리, 스트리밍 채팅(취소·재개), 메시지 분기(재생성·수정), 계층형 장기 기억, 로어북, Character Card V2/V3 가져오기·내보내기, 아바타 이미지 생성, 선택형 리랭커, 디버그 패널, 안전 필터
- **현재 구현 수준 (M0 + M1 PR1 웹 UI 기반, 병합 대기)**: 모노레포·엄격 TS/ESLint, docker compose 인프라, DB 스키마 26개 테이블 마이그레이션, env/설정 검증, api(`GET /api/health`), worker 골격(토픽 생성 CLI, 이미지 수동 테스트 CLI), web 앱 셸(헤더·내비게이션·테마 토글)과 TanStack Router 라우트(홈, 캐릭터·세션·설정 플레이스홀더, `/status` 상태 페이지, 404), 포트 인터페이스와 `FakeLlmProvider`.

## 기술 스택

M0에서 실제로 해석(resolve)된 버전이다. 의존성 버전은 모두 정확한 버전으로 고정한다 (`pnpm-workspace.yaml`의 `savePrefix: ''`, `^`/`~` 금지).

| 항목 | 결정 / 버전 |
|---|---|
| 런타임 | Node.js 24 (`engines.node: ">=24.18 <25"`), pnpm 11 (`packageManager: pnpm@11.9.0`), 모든 패키지 ESM |
| 언어 | TypeScript 6.0.3 (typescript-eslint 8.74.0의 peer 범위 내 최고 버전. TS 7 네이티브 프리뷰는 타입 린트 API 부재로 사용 안 함) |
| 린트 | ESLint 10.16.0, typescript-eslint 8.74.0, `@eslint/js` 10.0.1, eslint-plugin-react-hooks 7.1.1, jiti 2.7.0 |
| 백엔드 | NestJS 12.6.3 (ESM) + Fastify 5.12.8. api 프로세스와 worker 프로세스(standalone application context) 분리 |
| 로그 | nestjs-pino 5.3.2 / pino 10.4.0 (JSON) |
| 검증 | zod 4.6.7 (`packages/shared` 스키마가 API DTO·SSE·Kafka 이벤트·Character Card의 단일 진실 원천) |
| ORM / DB | drizzle-orm 0.45.4 / drizzle-kit 0.31.11, pg 8.23.1. PostgreSQL 16 + pgvector 0.8.7 + pg_trgm (이미지 `pgvector/pgvector:0.8.7-pg16`) |
| 이벤트 | Kafka (이미지 `apache/kafka:4.4.0`, KRaft 단일 브로커, 힙 512MB). 클라이언트 `@confluentinc/kafka-javascript` 1.11.0. transactional outbox는 M3 |
| Kafka UI | `ghcr.io/kafbat/kafka-ui:v1.5.1` |
| LLM / 임베딩 | Ollama (호스트 직접 실행, Metal GPU). 기본 `qwen3:8b`(`think:false`), 임베딩 `bge-m3` (dense 1024차원) |
| 프론트 | React 19.3.1, Vite 8.4.0, `@vitejs/plugin-react` 6.3.0, TanStack Query 5.108.4, TanStack Router 1.170.46 (코드 기반 라우팅) |
| 프론트 UI 스택 (M1부터) | 도입됨 (M1 PR1): Tailwind CSS 4.3.5 + `@tailwindcss/vite` 4.3.5, `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.7.1, shadcn 방식 컴포넌트(Radix 없이 손으로 vendoring: `Button`, `Card` 등), TanStack Router 1.170.46. 상태 페이지와 `ThemeToggle`도 Tailwind로 전환됨. 미도입(후속 PR): react-hook-form + zod, TanStack Virtual, react-markdown + sanitize ([ADR-011](DECISIONS.md)) |
| 테마 | 시스템/라이트/다크 토글, localStorage `lcc.theme`, `<html>`의 `.dark` 클래스 ([ADR-012](DECISIONS.md)) |
| 테스트 | Vitest 5.1.2, unplugin-swc 2.0.0 (@swc/core 1.16.22), testcontainers 12.2.2 (`@testcontainers/postgresql`, `@testcontainers/kafka`), @testing-library/react 16.3.3 / dom 10.4.2 / user-event 14.6.13, jsdom 31.0.1. Playwright는 M1 이후 |
| 개발 도구 | concurrently 10.0.7, lefthook 2.2.4 (pre-commit) |
| 이미지 생성 | Python 3.12.13 + mflux 0.24.0 (`tools/image-gen/uv.lock`, `uv sync --locked`). 생성 기능 자체는 M5.5 |
| 이미지 저장 (M5.5) | 로컬 파일시스템 `data/blobs` (sha256 내용 주소) + DB 메타데이터. 변환은 sharp |
| 토크나이저 (M1 I3부터) | `@huggingface/tokenizers` 0.2.0 (`packages/adapters`, 순수 JS). `@huggingface/transformers`는 쓰지 않는다 ([ADR-029](DECISIONS.md)). 토크나이저 파일은 `make tokenizers`로 `TOKENIZER_CACHE_DIR`에 내려받고(기본 `Qwen/Qwen3-8B`, 고정 리비전 + sha256), 런타임에는 네트워크를 쓰지 않는다. 파일이 없으면 휴리스틱 추정으로 대체 |

pnpm 11 설정 (`pnpm-workspace.yaml`):
- `allowBuilds` 허용 목록: `@confluentinc/kafka-javascript`, `@swc/core`, `esbuild`만 `true`. `lefthook`, `cpu-features`, `ssh2`, `protobufjs`는 명시적으로 `false` (빌드 스크립트 차단). lefthook 훅 설치는 `make setup`이 명시적으로 `pnpm exec lefthook install` 실행.
- `verifyDepsBeforeRun: warn`: `node_modules`가 lockfile과 어긋나도 `pnpm run`/`pnpm exec`가 조용히 install을 실행하지 않고 경고만 낸다.

## 로컬 포트

| 대상 | 포트 | 비고 |
|---|---|---|
| Postgres | `15432` (`POSTGRES_HOST_PORT`) | `127.0.0.1` 바인딩 고정 |
| Kafka (호스트 리스너) | `19092` (`KAFKA_HOST_PORT`) | `127.0.0.1` 바인딩 고정, 광고 주소도 같은 변수를 쓰며 `127.0.0.1` (IPv6 `::1` 우회 방지) |
| kafka-ui | `18080` (`KAFKA_UI_HOST_PORT`) | `127.0.0.1` 바인딩 고정, 인증 없음, 읽기 전용(`KAFKA_CLUSTERS_0_READONLY: "true"`). compose 프로필 `tools`(`make kafka-ui`로만 기동, `restart: "no"`) |
| api | `3000` | 기본 `127.0.0.1` (`API_HOST`/`API_PORT`). Host 허용 목록 적용 (그 외 421) |
| web (Vite dev) | `5173` (`WEB_DEV_PORT`) | `127.0.0.1`, `strictPort`, `/api`를 api로 프록시 (`changeOrigin: false`). `vite preview`는 `4173` (`WEB_PREVIEW_PORT`)이며 `/api`는 지원하지 않음 (421) |
| Ollama | `11434` | 호스트에서 직접 실행 |

- 기본 호스트 포트(15432, 19092, 18080, 3000, 5173)는 흔히 쓰이는 기본값(5432, 9092, 8080)과의 충돌을 피하려고 고른 값이다. 모든 호스트 포트는 `.env`로 바꿀 수 있다 (`POSTGRES_HOST_PORT`, `KAFKA_HOST_PORT`, `KAFKA_UI_HOST_PORT`, `API_PORT`, `WEB_DEV_PORT`, `WEB_PREVIEW_PORT`).
- 바인드 주소는 compose에서 `127.0.0.1`로 고정이며 환경 변수로 바꿀 수 없다 (보안). `DATABASE_URL`의 포트는 `POSTGRES_HOST_PORT`와, `KAFKA_BROKERS`의 포트는 `KAFKA_HOST_PORT`와 일치해야 한다.
- docker compose 프로젝트 이름: `lcc`

## 명령어

검증 여부는 2026-11-29 M0 검증 기준이다. 상세 절차는 [로컬 실행 가이드](design/RUNBOOK.md).

| 용도 | 명령어 | 검증 여부 |
|---|---|---|
| 사전 요건 확인 | `make check-prereqs` (node 24, pnpm 11, docker compose v2, uv, ollama) | 이번 기록에서 실행 결과 미확인 |
| 설치/초기화 | `make setup` (pnpm install --frozen-lockfile, `.env` 생성(없을 때만), `qwen3:8b`·`bge-m3` pull(없을 때만), `uv sync --locked --project tools/image-gen`, `pnpm build`, `make tokenizers`(`SKIP_TOKENIZERS=1`이면 생략), lefthook 설치). `SKIP_IMAGE_GEN=1`이면 image-gen venv 생략 | 이번 기록에서 실행 결과 미확인 (의존성·uv.lock은 존재) |
| 인프라 기동 | `make up` (postgres, kafka를 `docker compose up -d --wait`. kafka-ui는 띄우지 않음) | 검증됨 |
| kafka-ui 기동 | `make kafka-ui` (`--profile tools`, 인증 없는 읽기 전용 UI `http://127.0.0.1:18080`. 사용 후 `make down`으로 중지) | Makefile·compose 확인, 통합 테스트 `infra-config.int.test.ts` |
| 인프라 중지 | `make down` (`docker compose --profile tools down`, 볼륨 유지, `-v` 사용 안 함) | Makefile 확인 |
| 스키마 drift 검사 | `make db-drift` (빌드 후 임시 복사본에서 `drizzle-kit check` + `generate </dev/null`, 차이가 있으면 실패) | 통과 (2026-11-29) |
| 빌드 | `make build` (`pnpm build` = `tsc -b tsconfig.build.json`) | 검증됨 |
| 마이그레이션 | `make migrate` (`@lcc/db` migrate CLI, 멱등. `0004`(I6a)는 api를 중지한 상태에서 실행, [로컬 실행 가이드](design/RUNBOOK.md#채팅-스트리밍-운영-m1-i6a)) | 통합 테스트로 검증 (`migrations.int.test.ts`) |
| 시드 | `make seed` (`local` 사용자 1행, 멱등) | 통합 테스트로 검증 (`seed.int.test.ts`) |
| 토픽 생성 | `make topics` (`config/topics.yaml` 기준 28개, 멱등) | 검증됨 |
| 토크나이저 다운로드 | `make tokenizers` (빌드 후 `pnpm --filter @lcc/adapters run tokenizers`, 기본 chat 프로필의 토크나이저를 `TOKENIZER_CACHE_DIR`에 받음. 매니페스트 전체는 `pnpm --filter @lcc/adapters run tokenizers --all`). `make setup`이 `pnpm build` 뒤에 실행하며 `SKIP_TOKENIZERS=1`이면 건너뜀 | 구현 중 실제 다운로드로 매니페스트 sha256을 확정했고, 로드 결과가 Python `tokenizers`와 13/13 일치함을 I3 검증에서 확인. 다운로더는 단위 테스트(가짜 fetch)로 검증 |
| 개발 서버 | `make dev` (up → build → tsc watch + api + worker + web). api `http://127.0.0.1:3000`, web `http://127.0.0.1:5173` | 검증됨 |
| 타입체크 | `make typecheck` (`pnpm typecheck`: `tsc -b` + 패키지별 typecheck + 루트 tsconfig) | 통과 |
| 린트 | `make lint` (`eslint . --max-warnings 0`) | 통과 |
| 전체 테스트 | `make test` (typecheck → lint → `vitest run`). 네트워크·토크나이저 캐시 불필요 | 통과: 131 파일 / 3719 테스트 (M1 I6b 최종, 2026-11-30) |
| 단위 테스트만 | `make test-unit` (`vitest run --exclude "**/*.int.test.ts"`) | 검증됨 |
| E2E | `make e2e` (M1 이후 Playwright 예정, 현재 안내 메시지만 출력하고 종료 코드 0) | 검증됨 (플레이스홀더) |
| 이미지 수동 테스트 | `make image-test PROMPT="..."` (mflux 서브프로세스. 최초 실행 시 모델 약 17GB 다운로드, 약 8GB RAM) | 단위 테스트만 검증, 실제 생성은 수동·선택 |
| eval / 백업 / 복원 | `make eval`, `make backup`, `make restore` | 미구현 (M4/M7) |

## 디렉터리 구조

```
local-character-chat/
├─ docker-compose.yml   # postgres(pgvector), kafka(KRaft), kafka-ui. name: lcc
├─ Makefile
├─ .env.example
├─ lefthook.yml
├─ pnpm-workspace.yaml  # apps/*, packages/*, savePrefix '', allowBuilds
├─ tsconfig.base.json / tsconfig.build.json (솔루션 참조) / tsconfig.json (루트 TS 파일)
├─ eslint.config.ts / vitest.config.ts (test.projects)
├─ config/ models.yaml, topics.yaml
├─ apps/ api, worker, web
├─ packages/ shared, core, db, adapters, testing
├─ tools/image-gen/     # pyproject.toml + uv.lock (mflux 0.24.0, Python 3.12)
├─ data/                # gitignore (BLOB_ROOT)
└─ docs/                # 한국어 설계·진행 기록
```

| 위치 (패키지) | 역할 |
|---|---|
| `apps/api` (`@lcc/api`) | NestJS + Fastify. `GET /api/health`, `/api/personas`(I2), `/api/characters`(I3, `src/characters`, `src/tokenizer`), `/api/sessions`(I4, `src/sessions`), `/api/models`(I4, `src/models`), 컨텍스트 빌더(I5, `src/chat-context`: 순수 함수 `buildChatContext`와 플랫폼 템플릿, HTTP 노출 없음, [ADR-034](DECISIONS.md)), 공유 `OllamaModule`(`src/infra/ollama.module.ts`, 토큰 `OLLAMA_HTTP_CLIENT`, health와 models가 같은 인스턴스 사용), **채팅 스트리밍(I6a, `src/chat`: `POST /api/sessions/:id/messages`, `GET /api/generations/:id/stream`, `ChatService`, `GenerationRunner`, `GenerationRegistry`, `InMemoryGenerationBuffer`, `GenerationStreams`(SSE), `sse.ts`, `generation-log.ts`, `llm-request.ts`), `src/infra/llm.module.ts`(토큰 `LLM_PROVIDER` = `OllamaLlmProvider`), `src/sessions/session-repository.module.ts`, `src/common/request-log.ts`(`Idempotency-Key` 헤더 값을 요청 로그에서 `[REDACTED]`로 가림)**, 4 MiB 본문 한도(`createApiFastifyAdapter`), 공통 zod 파이프/인터셉터/예외 필터. `createApp(env)`를 main과 테스트가 공유 |
| `apps/worker` (`@lcc/worker`) | NestJS standalone context. 부팅 연결 점검, 하트비트, 시그널 종료. CLI: `create-topics`, `image-test`. consumer/OutboxRelay는 M3 |
| `apps/web` (`@lcc/web`) | React + Vite. `src/app`(앱 셸), `src/routes`(코드 기반 라우트 트리, `id-params.ts`의 UUID 검증 파라미터), `src/router.ts`(`createAppRouter`), `src/components/ui`(shadcn 방식 `button`, `card`, 네이티브 `<select>` 래퍼 `select`)와 `src/components`(`EmptyState`, `ConfirmDialog` 등. `PlaceholderPage`는 I4에서 삭제됨), `src/lib`(`cn`), `src/features`(`home`(캐릭터 그리드), `characters`(편집기·상세·삭제, M1 I3), `sessions`(새 대화 대화상자 `NewSessionDialog`, 목록 `SessionList`, 대화 화면 `SessionPage`, M1 I4. **채팅 화면은 `sessions/chat/`(M1 I6b)**: `ChatPanel`(상태·목록·라이브 영역 조립), `useChatController`(전송·스트림·붙기 상태 기계), `Composer`·`composer-keys.ts`(입력창과 키 규칙), `MessageList`(이전 메시지 더 보기·스크롤 앵커·자동 스크롤), `MessageBubble`(상태별 렌더링, `assertNever`)), `settings`(페르소나), `not-found`, `status`), 테마(`src/theme`), API 클라이언트(`src/api`: `client.ts`의 `openEventStream`, `sse.ts`의 fetch 스트리밍 SSE 파서 `parseSseStream`, `chat.ts`의 `sendMessage`·`openGenerationStream`, `sessions.ts`의 `useInfiniteQuery` 메시지 목록), 스타일(`src/styles.css`: Tailwind 토큰) |
| `packages/shared` (`@lcc/shared`) | 순수 zod: 브랜드 ID, enum 배열, `Result`, 이벤트 envelope, health/ApiError DTO, 설정, models/topics yaml 스키마, 캐릭터·세션(`sessions.ts`)·`/api/models`(`models.ts`) 계약, 매크로 치환 `substituteMacros`/`macroUserName`(`macros.ts`, 웹과 이후 I5가 공유), **채팅 계약(I6a, `chat.ts`: 전송 요청·응답, `Idempotency-Key` 스키마, SSE 이벤트 판별 유니온 `meta`/`token`/`done`/`error`/`cancelled`/`blocked`, `GENERATION_ERROR_CODES`와 한국어 메시지)** |
| `packages/core` (`@lcc/core`) | 포트(인터페이스) 18개. 구현 없음. `@lcc/shared`만 의존 |
| `packages/db` (`@lcc/db`) | Drizzle 스키마(27 테이블), 마이그레이션(`0000`~`0004`), `createDbClient`, `runMigrations`, `seedLocalUser`, migrate/seed CLI, 저장소(`src/repositories`: 페르소나, 캐릭터, 세션(`sessions.ts`, M1 I4, I5의 `getChatContextSource`, I6a의 페이지네이션 `listActivePath` 포함), **채팅(`chat.ts`, I6a: `createChatRepository`의 `sendMessage`/`completeGeneration`/`failGeneration`/`failOrphanedGenerations`/`findIdempotency`)**, `prompt-hash`) |
| `packages/adapters` (`@lcc/adapters`) | env 스키마·`.env` 로더·YAML 로더, Ollama HTTP 클라이언트(I6a: `chatStream`, `ollama-chat.ts` NDJSON 파서, `OllamaLlmProvider`, `LlmChatError`), Kafka 팩토리·`ensureTopics`, root logger, `withTimeout`, **토크나이저**(`src/tokenizer/*`: 매니페스트, HF 토큰 카운터, 휴리스틱, 추정기, 다운로더)와 CLI `src/cli/fetch-tokenizers.ts` (M1 I3) |
| `packages/testing` (`@lcc/testing`) | `FakeLlmProvider`(I6a: `gate`, `holdAfterTokens`), `OllamaStub`(I6a: `/api/chat` NDJSON 모드), 컨테이너 헬퍼(`containers.ts`), 프로세스 헬퍼 |
| `config/` | `models.yaml`(모델 레지스트리), `topics.yaml`(7개 토픽 정의, 확장 시 28개) |
| `packages/db/migrations/` | `0000_extensions.sql`, `0001_init.sql`, `meta/` (drizzle-kit 생성물, 커밋 대상, ESLint 제외) |

패키지 의존 방향 (ESLint `no-restricted-imports`로 강제): `shared` ← `core` ← `adapters`, `shared` ← `db`, `core`+`shared` ← `testing`, `api`/`worker` ← 모든 패키지, `web` ← `shared`만. `shared`·`core`는 `node:*` import 금지(브라우저 사용 가능 유지).

## 컨벤션

- **TypeScript 엄격성은 사용자 필수 요구이며 완화 금지**. 상세는 [타입 안정성 정책](design/TYPE_SAFETY.md).
- **코드 주석과 커밋 메시지는 한국어** (사용자 전역 규칙). 식별자·로그 메시지·에러 코드·CLI 진단은 영어. 웹 UI 문구는 한국어. `CLAUDE.md`는 영어.
- `docs/` 문서는 한국어, 파일명은 영어.
- 새로운 `as` 단언, 억제 주석(`@ts-ignore` 등), `eslint-disable`은 저장소에 없다. 추가는 리뷰에서 반드시 확인한다.
- 모든 패키지는 ESM이며 상대 import에 `.js` 확장자를 쓴다 (api/worker/라이브러리).
- Nest는 tsc 산출물(`dist`)로만 실행한다 (tsx/esbuild는 데코레이터 메타데이터를 내지 않아 DI가 조용히 깨진다). Vitest에서는 `unplugin-swc`(`legacyDecorator` + `decoratorMetadata`)를 쓴다.
- env는 dotenv 없이 로드한다: 워크스페이스 루트(`pnpm-workspace.yaml` 탐색)의 `.env`를 `node:util` `parseEnv`로 파싱, `process.env`가 우선, `process.env`는 변경하지 않는다. 테스트는 명시적 env 레코드만 쓰고 `.env`를 읽지 않는다.
- env/설정 검증 실패 시 변수 이름과 문제만 출력하고 **값은 절대 출력하지 않는다** (종료 코드 1).
- 커밋 훅(lefthook pre-commit: `pnpm typecheck` → eslint `--max-warnings 0` on staged)과 `make test` 첫 단계(typecheck + lint)로 강제한다.
- **폐기된(deprecated) DOM 속성은 `Reflect.get`으로 읽고 숫자 등으로 좁힌다**: `@typescript-eslint/no-deprecated`가 `event.keyCode`를 막지만 Safari IME 확정 Enter(`keyCode 229`)를 걸러내려면 필요하다. `apps/web/src/features/sessions/chat/composer-keys.ts`의 `legacyKeyCode`가 이 패턴이며 억제 주석·`as` 없이 쓰는 승인된 방식이다 (I6b 코드 리뷰 확인).
- 테스트 파일 명명 규칙은 [테스트 전략](TESTING.md) 참고.
- 브랜치 모델: `main`(릴리스) / `develop`(통합, GitHub 기본 브랜치) / `feature/<short-title>`. feature → develop은 Squash and merge, develop → main은 Create a merge commit, 병합은 소유자가 하거나, 사용자가 해당 PR 병합을 명시적으로 요청할 때만 Claude가 한다 ([ADR-021](DECISIONS.md)).
- GitHub 템플릿: `.github/ISSUE_TEMPLATE/`(feature, bug, task, 빈 이슈 비활성화), `.github/pull_request_template.md`, `.github/PULL_REQUEST_TEMPLATE/release.md`. 한국어, 템플릿 내 상대 링크 금지. 취약점 신고는 `SECURITY.md`(비공개 신고 전용).
- 이슈·PR 초안은 루트 `/.drafts/`(gitignore)에 쓰고, push·`gh` 쓰기는 사용자가 명시적으로 요청할 때만 한다. 상세는 `CLAUDE.md`.

## 환경 변수

이름과 용도만 기재한다 (값 기재 금지). 정의: `.env.example`, 서버 스키마 `packages/adapters/src/config/env.ts`. `make setup`이 `.env.example`을 `.env`로 복사한다 (이미 있으면 유지).

| 이름 | 용도 |
|---|---|
| `NODE_ENV` | `development`/`test`/`production` (기본 `development`) |
| `LOG_LEVEL` | pino 로그 레벨 (기본 `info`) |
| `API_HOST` | api 바인드 주소 (기본 `127.0.0.1`). web dev 프록시 대상 계산에도 쓰인다 (와일드카드·비루프백은 `127.0.0.1`, `::1`은 `[::1]`) |
| `API_PORT` | api 포트 (1~65535, 기본 3000). web dev 프록시 대상 포트도 이 값 |
| `WEB_DEV_PORT` | web dev 서버 포트이자 api Host 허용 목록에 쓰이는 포트 (1~65535, 기본 5173). `apps/web/vite.config.ts`가 같은 값을 읽는다 (이전의 "vite 하드코딩 5173과 일치" 제약은 대체됨, [ADR-020](DECISIONS.md)) |
| `WEB_PREVIEW_PORT` | `vite preview` 포트 (기본 4173). api 허용 목록에 없으므로 preview에서 `/api`는 421 |
| `POSTGRES_HOST_PORT` | compose Postgres 호스트 포트 (기본 15432, `127.0.0.1` 바인딩 고정). `DATABASE_URL` 포트와 일치해야 한다 |
| `KAFKA_HOST_PORT` | compose Kafka 호스트 리스너 포트 (기본 19092, 광고 주소도 같은 변수, `127.0.0.1` 고정). `KAFKA_BROKERS` 포트와 일치해야 한다 |
| `KAFKA_UI_HOST_PORT` | kafka-ui 호스트 포트 (기본 18080, `127.0.0.1` 고정, 읽기 전용) |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | docker compose postgres 초기화용. `DATABASE_URL`의 사용자·비밀번호·DB 이름과 일치해야 한다. `.env.example`의 기본값은 명백한 예시 값(`example_user`, `example_password`, DB 이름 `lcc`)이며 로컬 전용이다. 이미 초기화된 Postgres 볼륨은 기존 사용자·비밀번호를 유지하므로, 기존 `.env` 값을 유지하거나 `docker compose down -v`(로컬 DB·Kafka 데이터 삭제)로 재초기화한다 ([ADR-020](DECISIONS.md)) |
| `DATABASE_URL` | Postgres 접속 URL (필수, `postgres`/`postgresql` 프로토콜). db CLI는 이 변수만 검증한다 |
| `KAFKA_BROKERS` | 쉼표 구분 `host:port` 목록 (기본 `127.0.0.1:19092`) |
| `KAFKA_CLIENT_ID` | Kafka 클라이언트 ID (기본 `lcc`) |
| `OLLAMA_BASE_URL` | Ollama 주소 (기본 `http://127.0.0.1:11434`) |
| `GENERATION_START_TIMEOUT_MS` | (I6a) 채팅 생성에서 Ollama 호출 시작부터 **첫 토큰(또는 완료)**까지의 제한 ms. 모델 콜드 로드·Ollama 대기열 포함. 1000~300000, 기본 120000. 초과하면 `timeout`으로 실패한다. 상한이 300000인 이유는 Node HTTP 클라이언트(undici)의 기본 `headersTimeout`/`bodyTimeout`이 300초이기 때문이다 ([ADR-035](DECISIONS.md)) |
| `GENERATION_IDLE_TIMEOUT_MS` | (I6a) 첫 토큰 이후 **청크 사이** 최대 간격 ms. 1000~300000, 기본 60000. 초과하면 `timeout`으로 실패하고 부분 응답을 저장한다 |
| `SSE_HEARTBEAT_INTERVAL_MS` | (I6a) SSE `: ping` 주석 프레임 간격 ms. 1000~60000, 기본 15000 |
| `RERANKER` | 리랭커 provider `noop`/`onnx`/`http` (기본 `noop`. M0에서는 상태 표시만) |
| `BLOB_ROOT` | blob·임시 파일 루트 (기본 `./data`, 워크스페이스 루트 기준) |
| `MODELS_CONFIG_PATH` / `TOPICS_CONFIG_PATH` | `config/models.yaml` / `config/topics.yaml` 경로 (워크스페이스 루트 기준) |
| `HEALTH_TIMEOUT_MS` | health 프로브별 타임아웃 ms (100~10000, 기본 2000). `GET /api/models`의 Ollama 설치 여부 조회(`/api/tags`)도 같은 값으로 제한한다 ([ADR-033](DECISIONS.md)) |
| `PROMPT` | `make image-test` 전용. 환경 변수로만 전달 (비어 있지 않음, 2000자 이하, NUL 불가) |
| `SKIP_IMAGE_GEN` | `make setup`에서 `1`이면 image-gen venv 생략 |
| `TOKENIZER_CACHE_DIR` | 토크나이저 파일 디렉터리 (기본 `./.cache/tokenizers`, 워크스페이스 루트 기준, gitignore). `make tokenizers`가 채우고 api가 부팅 시 읽는다. 없으면 휴리스틱 추정 |
| `HF_TOKEN` | (선택) 접근 승인이 필요한 gated 토크나이저를 받을 때만. 기본 모델에는 불필요. `ServerEnv`에 들어가지 않고 `.env.example`에는 주석 예시만 있다 |
| `SKIP_TOKENIZERS` | `make setup`에서 `1`이면 토크나이저 다운로드 생략 (앱은 읽지 않음) |
| `OLLAMA_FLASH_ATTENTION` / `OLLAMA_KV_CACHE_TYPE` / `OLLAMA_NUM_PARALLEL` / `OLLAMA_MAX_LOADED_MODELS` / `OLLAMA_KEEP_ALIVE` | Ollama 서버 권장 설정. 이 앱은 읽지 않으며 `.env.example`에는 주석으로만 있다. Ollama를 실행하는 셸/launchctl에 설정 |

## 외부 연동 서비스

| 서비스 | 경계 |
|---|---|
| Hugging Face Hub (설치 시점만) | `make tokenizers`가 고정 호스트의 고정 리비전 URL에서 `tokenizer.json`/`tokenizer_config.json`을 내려받는다 (타임아웃 60초, sha256·크기 검증). **앱 런타임은 호출하지 않는다** ([ADR-029](DECISIONS.md)) |
| Ollama (`:11434`, 호스트) | M0: `/api/version`, `/api/tags`(health 프로브). **M1 I6a: `/api/chat`(스트리밍 NDJSON, `OllamaLlmProvider`)**. `/api/embed`는 M4. LlmProvider/EmbeddingProvider 포트 뒤 |
| Postgres (`:15432`, Docker) | 메타·메시지·벡터·outbox·트레이스 |
| Kafka (`:19092`, Docker) | 도메인 이벤트. outbox를 통해서만 발행 (M3). M0: health 프로브, 토픽 생성 |
| kafka-ui (`:18080`) | consumer lag·토픽 확인용. 인증 없음 (로컬 바인딩 전제). 기본 기동 대상이 아니며 `make kafka-ui`로만 띄운다 ([ADR-017](DECISIONS.md)) |
| mflux CLI | worker가 서브프로세스로 spawn (셸 미사용). M0는 `image-test` CLI만 |
| 리랭커 사이드카 (선택, M6) | Python sentence-transformers + MPS, HTTP |

## 용어집

| 용어 | 설명 |
|---|---|
| 세션 | 한 캐릭터와의 대화방. 기억은 세션 단위로 분리 |
| character_version | 불변 캐릭터 버전. 세션은 특정 버전에 고정 |
| 활성 경로 | `active_leaf_id`에서 `parent_id`를 따라 올라가는 메시지 경로 |
| 분기 | 재생성/수정으로 생긴 형제 메시지 노드 |
| summary_watermark | 요약이 완료된 지점. 이후 턴은 절대 잘라내지 않음 |
| outbox | 도메인 쓰기와 같은 트랜잭션에 기록되는 이벤트 테이블 |
| lease | GPU 사용 권한 (`shared`/`exclusive`) |
| prefix cache | 프롬프트 앞부분 KV 캐시 재사용. 안 바뀌는 내용을 앞에 배치 |
| RRF | Reciprocal Rank Fusion, 검색 결과 병합 |
| DLQ | Dead Letter Queue |
| 로어북 | 키워드/의미 유사도로 트리거되는 세계관 항목 |
| Card V2/V3 | 캐릭터 카드 교환 포맷 |
| 슬롯 ① | 프롬프트 블록 ①(플랫폼 규칙 + 캐릭터 정의). 캐릭터 편집기의 토큰 추정은 작성자 필드(시스템 프롬프트·설명·성격·시나리오·예시 대화)만 센다 (I5 Q6 = B, 영구) |
| 슬롯 ②④⑥⑦ | I5 컨텍스트 빌더의 나머지 블록: ② 페르소나, ④ 기록, ⑥ 플랫폼 후행 지시 + 캐릭터의 post-history, ⑦ 최신 사용자 메시지 ([LLM·모델](design/LLM_AND_MODELS.md#구현-현황-m1-i5-as-built)) |
| generationId | 한 생성의 식별자. 조수 메시지의 UUIDv7과 같다 ([ADR-035](DECISIONS.md)) |
| `Idempotency-Key` | 메시지 전송 재시도를 구분하는 헤더. 같은 키·같은 내용이면 200으로 기존 응답 ([ADR-036](DECISIONS.md)) |
| 부팅 스윕 | api 시작 시 `streaming`으로 남은 메시지를 `failed`/`interrupted`로 바꾸는 작업 |
| `context_overflow` | 고정 슬롯(①②⑥⑦)만으로 `num_ctx - 출력 예약`을 넘을 때 빌더가 돌려주는 오류 (LLM 호출 없음) |
| 브랜드 ID | `z.uuid().brand<...>()`로 만든 타입 구분 ID (`SessionId`, `MessageId` 등) |
| 포트 | `@lcc/core`의 인터페이스. 구현은 `@lcc/adapters` 또는 `@lcc/testing`(Fake) |
