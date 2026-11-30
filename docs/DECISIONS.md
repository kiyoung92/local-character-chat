# 의사결정 기록

최종 수정: 2026-11-30

ADR-001~010은 2026-11-29 사용자와 합의된 설계에서 확정되었다. ADR-011~012는 같은 날 사용자가 확정한 설계 §22/§23, ADR-013~015는 M0 구현 중, ADR-016~019는 M0 보강에서 내린 결정이다. ADR-024~026은 M1 I2, ADR-027~030은 M1 I3, ADR-031~033은 M1 I4, ADR-034는 M1 I5, ADR-035~037은 M1 I6a(채팅 스트리밍 백엔드·계약)에서 내린 결정이다.

## ADR-001: 백엔드는 Python 대신 NestJS

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 캐릭터 채팅 백엔드 언어/프레임워크를 선택해야 했다. 사용자가 TypeScript 타입 안정성을 필수 요구로 명시했다.
- 결정: NestJS (Fastify 어댑터). api 프로세스와 worker 프로세스(standalone application context)를 분리한다. 프론트는 React + Vite + TanStack Query, pnpm workspace 모노레포.
- 검토한 대안: Python 백엔드.
- 선택 이유: 프론트·백엔드·이벤트·카드 스키마를 `packages/shared`의 zod로 단일 원천화하고 전 구간 엄격 TypeScript를 적용하기 위함 ([타입 안정성 정책](design/TYPE_SAFETY.md)). Python은 이미지 생성 CLI와 선택적 리랭커 사이드카에만 사용한다.
- 영향: DTO는 class-validator 대신 zod + `ZodValidationPipe`. api/worker는 `module: NodeNext` + 데코레이터 설정.

## ADR-002: ORM은 Prisma 대신 Drizzle

- 날짜: 2026-11-29
- 상태: 유효
- 배경: pgvector, pg_trgm, 재귀 CTE, `FOR UPDATE SKIP LOCKED` 등 raw SQL 사용이 많다.
- 결정: Drizzle + drizzle-kit 마이그레이션.
- 검토한 대안: Prisma.
- 선택 이유: pgvector·raw SQL 지원과 타입 추론 때문 (Prisma 사용 안 함).
- 영향: `packages/db`에 Drizzle 스키마·마이그레이션. 타입은 Drizzle 추론 활용.

## ADR-003: 로컬 벡터 저장소는 Qdrant 대신 pgvector

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 16GB 통합 메모리 환경에서 추가 서비스 부담을 줄여야 한다. 하이브리드 검색(벡터+trigram)을 SQL 1회로 수행하고 활성 분기 경로로 필터링해야 한다.
- 결정: PostgreSQL 16 + pgvector + pg_trgm에 메타데이터·메시지·벡터·outbox·트레이스를 모두 저장한다. `VectorStore`/`CharacterSearch` 포트로 추상화한다.
- 검토한 대안: Qdrant (로컬 도입).
- 선택 이유: 별도 서비스 없이 단일 SQL로 하이브리드 검색과 필터를 처리, 트랜잭션 일관성, 메모리 절약.
- 영향: 프로덕션에서는 Qdrant(벡터), ScyllaDB(messages), OpenSearch(검색)로 교체하는 대응표를 유지 ([아키텍처](ARCHITECTURE.md)).

## ADR-004: Kafka + transactional outbox (pg-boss 제외)

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 요약, 임베딩, 사실 추출, 트레이스, 이미지 생성 등 모든 비동기 작업을 재처리 가능하게 해야 하며, 이벤트 기반 설계를 프로덕션 수준으로 검증하려 한다.
- 결정: Kafka (KRaft 단일 브로커, 힙 512MB) + transactional outbox. worker의 OutboxRelay가 `FOR UPDATE SKIP LOCKED`로 발행, 멱등 consumer(`processed_events`), retry 토픽, DLQ. 클라이언트 `@confluentinc/kafka-javascript`. pg-boss는 사용하지 않는다.
- 검토한 대안: pg-boss (Postgres 기반 큐). Redpanda는 메모리 부족 시 코드 변경 없이 대체 가능한 대안으로 남긴다.
- 선택 이유: 프로덕션 구조(Kafka, Debezium CDC로의 이행)와 동일한 이벤트 모델을 로컬에서 검증하기 위함.
- 영향: M3에서 구현. 토큰 스트리밍·기억 검색·설정 알림·foreground lease는 Kafka를 거치지 않는다. 상세 [이벤트 아키텍처](design/EVENT_ARCHITECTURE.md).

## ADR-005: 리랭커는 선택 기능, 기본 끄기

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 16GB 메모리와 Mac에서 Node ONNX의 GPU 가속 부재 때문에 리랭커는 지연과 메모리 부담이 크다.
- 결정: 런타임 토글. `NoopReranker`(기본) / `OnnxReranker` / `HttpReranker`(Python 사이드카, MPS). 세션 `rerank_mode` → 전역 `app_settings.reranker` → `.env RERANKER=noop` 순으로 적용. 타임아웃·연속 실패 시 서킷으로 폴백.
- 검토한 대안: 리랭커 상시 사용 / 미구현.
- 선택 이유: 품질 이득을 eval로 on/off 비교하되, 장애나 지연이 채팅을 막지 않게 한다 (채팅 최우선 원칙).
- 영향: Mac은 http, Ubuntu+NVIDIA는 onnx(CUDA) 권장. 상세 [기억 시스템](design/MEMORY_SYSTEM.md).

## ADR-006: zod 단일 진실 원천과 엄격 TypeScript

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 사용자 필수 요구 (완화 금지).
- 결정: `packages/shared`의 zod 스키마를 API DTO·SSE·Kafka 이벤트·Character Card의 단일 원천으로 하고, 런타임 경계마다 zod 검증. strict 계열 tsconfig + typescript-eslint strictTypeChecked.
- 검토한 대안: 규칙 완화 (사용자 요구로 배제).
- 선택 이유: 타입 안정성 강제.
- 영향: [타입 안정성 정책](design/TYPE_SAFETY.md).

## ADR-007: 이미지 생성은 mflux CLI 서브프로세스

- 날짜: 2026-11-29
- 상태: 유효
- 배경: Ollama는 v0.32.6(2026-08)에서 이미지 생성을 제거했다. 설치된 0.40.18에서 `x/flux2-klein`은 "image generation models are not currently supported" 에러를 낸다. 이미지 생성은 Ollama를 쓸 수 없다.
- 결정: mflux 0.24.0 (Python, MLX) + FLUX.2 Klein 4B 4bit를 **CLI 서브프로세스**로 호출한다 (Python 서버 없음). worker의 `MfluxCliImageGenerator`가 `tools/image-gen/.venv/bin/mflux-generate-flux2 --model flux2-klein-4b --quantize 4`를 인자 배열로 spawn (셸 미사용). 타임아웃 5분, AbortSignal → SIGTERM 후 5초 뒤 SIGKILL. 생성 중에는 exclusive lease로 Ollama 모델을 언로드한다.
- 실측 (2026-11-29, 참고/검증 환경: M1 Pro): 768×768 4단계 생성 33~37초, 캐시 있을 때 로딩 약 6초, 생성 중 MLX 최대 3.41GB, 프로세스 최대 메모리 약 8GB (bf16 로드 후 런타임 양자화), HF 캐시 약 17GB. 애니메풍 아바타 품질 양호, seed가 달라도 특징 유지.
- 검토한 대안: `ComfyUiImageGenerator`(SDXL 애니메 모델), `HttpImageGenerator`(프로덕션), `OllamaImageGenerator`(Ollama 기능 복원 시) — 모두 `ImageGenerator` 포트의 대안 어댑터로 남긴다. 상시 Python 서버는 채택하지 않음.
- 선택 이유: 상시 서버가 없어 종료 후 메모리가 자동 반환되고(16GB 환경에 중요), 직접 구현 코드가 최소다.
- 영향: 생성 중 약 8GB 독점이므로 채팅과 배타 실행(GPU 스케줄러). 후속: `mflux-save`로 4bit 모델 사전 저장 시 로딩 메모리·디스크 절감 실측. 상세 [이미지 생성](design/IMAGE_GENERATION.md).

## ADR-008: 로컬 파일시스템 내용 주소 Blob 저장

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 아바타·카드 PNG 등 이미지 저장 방식이 필요하다. 로컬 전용이며 프로덕션은 S3/MinIO + CDN으로 이행 가능해야 한다.
- 결정: `data/blobs/sha256/ab/cd/<sha256>.<ext>` 형태의 로컬 파일시스템 sha256 내용 주소 저장 + DB 메타데이터 (`blobs`, `blob_variants`). `BlobStorage` 포트, `LocalFsBlobStorage` 구현. 경로는 서버가 조합하고 입력은 64 hex만 허용.
- 검토한 대안: MinIO/S3 로컬 컨테이너 (프로덕션 대응으로만 남김).
- 선택 이유: 추가 컨테이너 없이 중복 제거·불변 캐시(`immutable`, `ETag=sha256`)가 가능하고 메모리를 절약한다.
- 영향: GC(미참조 24시간), 백업은 pg_dump와 `data/blobs`를 동시에. 상세 [이미지 저장](design/IMAGE_GENERATION.md).

## ADR-009: 기본 호스트 포트와 compose 프로젝트 이름

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 흔히 쓰이는 기본 포트(Postgres 5432, Kafka 9092, kafka-ui 8080)는 개발 머신의 다른 서비스와 충돌하기 쉽다. Ollama는 호스트에서 `11434`로 실행한다.
- 결정: Postgres `15432`, Kafka `19092`(호스트 리스너), kafka-ui `18080`, api `3000`, web `5173`, Ollama `11434`. docker compose 프로젝트 이름 `lcc`.
- 검토한 대안: 기본 포트 사용 (충돌 가능성으로 배제).
- 선택 이유: 흔한 기본값을 피해 다른 로컬 서비스와 공존하기 쉽다.
- 영향: 문서의 접속 정보는 위 기본 포트를 따른다. 이후 호스트 포트를 env로 바꿀 수 있게 되었다 ([ADR-020](#adr-020-공개-저장소-전환-호스트-포트-환경-변수화-루프백-바인딩-고정-웹-설정의-루트-env-단일-로딩)).

## ADR-010: 채팅 우선 GPU 스케줄링

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 단일 GPU(참고/검증 환경: M1 Pro 16GB)에서 채팅 생성, 임베딩, 요약, 이미지 생성이 경쟁한다.
- 결정: 우선순위 P0 채팅 > P1 긴급 요약 > P2 임베딩 > P3 일반 요약/사실추출/재색인. lease는 Postgres 행 + NOTIFY, 모드 `shared`/`exclusive`. P2/P3는 유휴 5초 이상일 때만 실행.
- 검토한 대안: 우선순위 없는 동시 실행.
- 선택 이유: 채팅 최우선 원칙, 부가기능 장애가 채팅을 막지 않도록.
- 영향: worker가 lease 시 consumer `pause()`/`resume()`. 상세 [아키텍처](ARCHITECTURE.md).

## ADR-011: 프론트엔드 UI 스택 (M1부터)

- 날짜: 2026-11-29
- 상태: 유효
- 배경: M0 상태 페이지는 UI 라이브러리 없이 일반 CSS였다. M1부터 채팅·캐릭터 편집 등 복잡한 화면이 필요하다. 사용자가 설계 §22에서 확정했다.
- 결정: React 19 + Vite + TanStack Query 유지, 스타일 Tailwind CSS v4, UI 컴포넌트 shadcn/ui(Radix 기반, 소스를 프로젝트에 복사하므로 엄격 TS 규칙을 동일 적용), 라우팅 TanStack Router(경로 파라미터 타입 검사), 폼 react-hook-form + zod(공유 스키마), 긴 메시지 목록 TanStack Virtual, 메시지 렌더링 react-markdown + sanitize(카드 유래 HTML 안전 처리).
- 검토한 대안: 사용자 확정 사항이라 대안 비교 기록 없음.
- 선택 이유: 타입 안전한 라우팅·폼과 공유 zod 스키마 재사용, 컴포넌트 소스 소유로 엄격 TS 규칙 적용 가능.
- 영향: M1에서 도입. 주요 화면: 홈, 캐릭터 상세/편집, 채팅, 설정. 도입 시 `web`의 의존 방향 규칙(`@lcc/shared`만 의존)은 유지.
- 갱신 (2026-11-29, M1 PR1 [기록](features/2026-11-29-m1-web-ui-foundation.md)):
  - **선택지 B 적용**: 소유자가 "M0 상태 페이지는 일반 CSS로 유지" 방침을 바꿔, 상태 페이지와 `ThemeToggle`을 PR1에서 Tailwind 유틸리티로 즉시 전환했다 (BEM CSS 삭제, 표시 문구·역할·aria 속성·네이티브 라디오 입력은 유지).
  - **shadcn/ui는 Radix 없이 손으로 vendoring**: `Button`(`asChild` 없음), `Card`, `EmptyState`, `PlaceholderPage`(**I4에서 삭제됨**, 마지막 사용처였던 `/sessions/$id`가 실제 화면으로 바뀜)를 `apps/web/src/components`에 직접 옮겨 엄격 TS 규칙(`as` 금지, 억제 주석 금지)에 맞게 수정했다. `@radix-ui/*`, shadcn CLI, `lucide-react`, `tw-animate-css`는 도입하지 않았다. Radix가 필요한 컴포넌트(대화상자 등)가 생기면 그때 다시 결정한다.
  - **TanStack Router는 코드 기반 라우팅**: 파일 기반 라우팅의 생성 파일 `routeTree.gen.ts`는 `eslint-disable`/`ts-nocheck`를 포함해 타입 안정성 정책(완화 금지)과 충돌하고, 라우터 Vite 플러그인은 자체 완결형 `vite.config` 테스트(`web-vite-config.test.ts`의 scratch `resolveConfig`, `infra-config.test.ts`의 정규식 검사)를 깨뜨린다. 따라서 `createRootRouteWithContext` + `addChildren`로 라우트 트리를 직접 구성한다.
  - 신규 의존성(모두 정확한 버전 고정): `@tanstack/react-router` 1.170.46, `class-variance-authority` 0.7.1, `clsx` 2.1.1, `tailwind-merge` 3.7.1, `tailwindcss` 4.3.5, `@tailwindcss/vite` 4.3.5.
- 갱신 (2026-11-29, M1 I4 [기록](features/2026-11-29-m1-sessions-models.md)): 대화상자·선택 컨트롤도 Radix 없이 구현했다. `NewSessionDialog`는 기존 `<dialog>` 방식을, 모델·페르소나 선택은 네이티브 `<select>`를 감싼 `components/ui/select.tsx`(새 의존성 없음)를 쓴다. 폼 라이브러리는 이번에도 도입하지 않았다.
- 갱신 (2026-11-29, M1 I3 [기록](features/2026-11-29-m1-character-crud.md)): 폼은 I2(페르소나)에 이어 I3(캐릭터 편집기)도 **손으로 만든 폼**(zod 공유 스키마 + `lib/field-errors.ts`)으로 구현했다. `react-hook-form`은 도입하지 않았다 (새 의존성 없음). 목록 필드(대체 인사, 예시 대화)의 항목 추가·삭제와 포커스 관리, 서버 오류의 전체 경로 매핑이 필요했지만 직접 구현으로 충분했다. 도입 여부는 폼이 더 복잡해지는 PR에서 다시 결정한다.

## ADR-012: 테마는 시스템 기본 + 토글, `.dark` 클래스

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 사용자가 설계 §23에서 확정. M0부터 적용.
- 결정: 기본값은 시스템 설정(`prefers-color-scheme`). 선택지 3개(시스템/라이트/다크), 선택값은 localStorage `lcc.theme`에 저장하고 zod로 읽기 검증(잘못된 값은 `system`). `system`일 때 OS 테마 변경을 `matchMedia` 이벤트로 즉시 반영. `<html>`에 `.dark` 클래스 + `color-scheme` 속성으로 적용. M0는 CSS 변수로 색을 정의하고 M1의 Tailwind v4는 `@custom-variant dark (&:where(.dark, .dark *))`로 같은 클래스를 쓴다. FOUC 방지를 위해 `index.html` `<head>`의 작은 인라인 스크립트가 React 렌더 전에 클래스를 적용한다. 토글은 헤더에 위치하며 키보드 조작·aria 라벨·현재 선택 텍스트 표시를 지원한다.
- 검토한 대안: 사용자 확정 사항이라 대안 비교 기록 없음.
- 선택 이유: 시스템 설정을 존중하면서 사용자가 명시적으로 덮어쓸 수 있게 한다.
- 영향: `apps/web/src/theme`(`theme.ts`, `useTheme.ts`, `ThemeToggle.tsx`), 인라인 스크립트와 테스트(`theme*.test.*`). 브라우저 QA 1회차에서 토글 포커스 링 미표시가 지적되어 수정됨 ([M0 기록](features/2026-11-29-m0-foundation.md)).
- 갱신 (2026-11-29, M1 PR1): Tailwind v4 도입으로 색은 `apps/web/src/styles.css`의 shadcn 방식 토큰(`--background`, `--foreground`, `--card`, `--primary`, `--muted-foreground`, `--border`, `--ring`, `--destructive` 등)을 `:root`와 `.dark`에 정의하고 `@theme inline`으로 Tailwind `--color-*`에 매핑한다. 상태 색은 Tailwind `--color-*` 네임스페이스와 충돌하지 않도록 `--status-{ok,warn,down,neutral}-{fg,bg}`로 이름을 바꿨다. `@custom-variant dark (&:where(.dark, .dark *));`로 `.dark` 클래스를 그대로 쓴다. 인라인 FOUC 스크립트는 변경 없음. `--color-*`에 16진수 값을 직접 대입하지 않는다 (`web-styles-contract.test.ts`가 강제).

## ADR-013: 테스트용 Kafka 이미지는 compose와 다르다

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 구현 계획은 testcontainers에서 `apache/kafka`가 지원되면 그것을, 아니면 `confluentinc/cp-kafka`를 쓰도록 했다. testcontainers 12.2.2의 `KafkaContainer`는 `confluentinc/cp-kafka`의 `/etc/confluent/docker/run` 시작 스크립트에 의존한다.
- 결정: 통합 테스트는 `confluentinc/cp-kafka:8.4.1`(KRaft, 힙 `-Xmx256m`), compose는 `apache/kafka:4.4.0`을 쓴다. 이미지 태그는 `packages/testing/src/containers.ts`의 상수에서만 관리한다. Postgres 이미지는 compose와 같은 태그를 쓴다.
- 검토한 대안: 테스트에서도 `apache/kafka` 사용 (testcontainers 12가 지원하지 않아 배제).
- 선택 이유: 지원되는 조합으로 실제 브로커를 대상으로 한 통합 테스트를 유지한다. cp-kafka 8.x는 KRaft 전용(Apache Kafka 4.x 기반)이라 동작 차이가 작다.
- 영향: 테스트와 로컬 브로커 이미지가 다르다는 점을 알고 있어야 한다 (브로커 설정 차이 가능성). 테스트 전략 문서와 현황 문서에 기록.

## ADR-014: api는 SIGTERM/SIGINT 명시 핸들러로 종료 (enableShutdownHooks 제거)

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 구현 계획 D10은 `enableShutdownHooks()`를 쓰도록 했다. 수정 사이클 1에서 SIGTERM/SIGINT 시 종료 코드 0을 보장하는 방식으로 바꾸기로 했다 (구체적 증상 기록은 M0 기록 참고).
- 결정: api는 SIGTERM/SIGINT에 대한 명시적 핸들러에서 앱을 닫고 종료 코드 0으로 끝낸다. `enableShutdownHooks`는 제거한다. worker는 라이프사이클 서비스가 같은 정리(하트비트 해제 → Kafka producer/admin 해제 → `pool.end()`)를 수행한다.
- 검토한 대안: `enableShutdownHooks()` 유지.
- 선택 이유: 종료 코드와 정리 순서를 직접 제어해 AC12(정상 종료 코드 0)를 만족.
- 영향: 이 변경은 수정 사이클 1에서 함께 반영됨. 같은 사이클에서 Kafka 중단 시 첫 체크를 `TIMEOUT`으로 분류하고, worker의 Kafka 도달 불가 시 종료 시간을 약 10.8초로 줄였다(`authenticationTimeout: 0`).

## ADR-015: enum은 pgEnum 대신 text + CHECK

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 메시지 상태, 역할 등 enum 값은 이후 마일스톤에서 확장될 수 있다.
- 결정: 모든 enum 컬럼을 `text` + CHECK 제약으로 구현한다. 허용 값은 `@lcc/shared`의 `as const` 배열이 단일 원천이며 DB CHECK, DTO, UI가 같은 배열을 쓴다.
- 검토한 대안: PostgreSQL `pgEnum`.
- 선택 이유: 값 확장 시 제약을 `NOT VALID` + `VALIDATE`로 교체해 락 영향을 줄일 수 있다 (`pgEnum`은 값 삭제·재정렬이 어렵다).
- 영향: 약간의 추가 SQL. [데이터 모델](DATA_MODEL.md)의 `M0 구현 확정 사항`.

## ADR-016: Host 허용 목록과 Vite 프록시 `changeOrigin: false`

- 날짜: 2026-11-29
- 상태: 유효
- 배경: api는 루프백에만 바인딩하지만, DNS rebinding으로 공격자 도메인이 `127.0.0.1`로 재해석되면 브라우저가 `/api/health` 등을 읽을 수 있다 (M0 보안 리뷰 LOW).
- 결정: Fastify `onRequest` 훅으로 Host를 검사해 허용 목록 밖이면 421 `MISDIRECTED_REQUEST`로 거부한다. 허용: `{127.0.0.1, localhost} × {API_PORT, WEB_DEV_PORT}`, 루프백 `API_HOST` × `API_PORT`, 포트 80이면 포트 없는 형태. Vite 프록시는 `changeOrigin: false`로 브라우저의 원래 Host를 api에 전달하고, `server.allowedHosts`는 `true`로 두지 않는다 (정적 테스트가 보호). 로그의 Host는 정제한다.
- 검토한 대안: Origin/CORS 기반 검사만 사용, `changeOrigin: true`(api가 항상 `127.0.0.1:3000`을 보게 되어 검사가 무의미해짐), 허용 목록 없이 바인딩에만 의존.
- 선택 이유: 인증이 없는 로컬 앱에서 가장 단순하고 확실한 DNS rebinding 방어이며, 프록시 경유 요청도 같은 규칙으로 검증된다.
- 영향: `WEB_DEV_PORT` env 추가(기본 5173). 당시에는 vite 하드코딩 포트와 일치해야 했으나 대체됨 (2026-11-29, [ADR-020](#adr-020-공개-저장소-전환-호스트-포트-환경-변수화-루프백-바인딩-고정-웹-설정의-루트-env-단일-로딩)). API 에러 코드 `MISDIRECTED_REQUEST` 추가 ([API 명세](API.md)). SSE/WebSocket은 Fastify 라우팅을 거쳐야 한다. CSRF 방어는 M1에서 별도로 추가한다. [아키텍처](ARCHITECTURE.md), [M0 보강](features/2026-11-29-m0-hardening.md).

## ADR-017: kafka-ui는 opt-in (compose 프로필 `tools`)

- 날짜: 2026-11-29
- 상태: 유효
- 배경: kafka-ui는 인증이 없고 기본 기동 대상이면 항상 노출된다 (M0 보안 리뷰 LOW).
- 결정: kafka-ui를 compose 프로필 `tools`로 분리하고 `restart: "no"`로 둔다. `make up`/`make dev`는 띄우지 않고 `make kafka-ui`로만 기동한다. `make down`은 `--profile tools`로 함께 중지한다.
- 검토한 대안: 인증 설정 추가, kafka-ui 제거.
- 선택 이유: 필요할 때만 노출하면 상시 공격 표면과 메모리(512m)가 줄고 설정 복잡도는 늘지 않는다.
- 영향: 기존 `make up`에서 kafka-ui가 사라졌다 ([로컬 실행 가이드](design/RUNBOOK.md)). 통합 테스트(`infra-config.int.test.ts`)가 프로필을 검증한다.

## ADR-018: `character_versions` 불변성은 DB 트리거로 강제

- 날짜: 2026-11-29
- 상태: 유효
- 배경: `character_version` 단독 삭제는 `chat_sessions.character_version_id` cascade로 그 버전에 고정된 대화를 지운다. 앱 수준 불변성만으로는 우회될 수 있다 (DB 리뷰 MEDIUM).
- 결정: `0002_character_versions_guard`로 `BEFORE UPDATE OR DELETE` 트리거를 둔다. UPDATE와 단독 DELETE는 SQLSTATE `23000`으로 거부하고, 소유 캐릭터가 이미 없는 cascade 삭제(캐릭터/사용자 삭제)는 허용한다. 함수는 `SET search_path = pg_catalog, public`, `public.` 한정, SECURITY INVOKER.
- 검토한 대안: 앱 수준 검사만, FK를 `restrict`로 변경(캐릭터 삭제 cascade가 막힘), 소프트 삭제.
- 선택 이유: 캐릭터 삭제 전파를 유지하면서 의도치 않은 버전 삭제·수정을 DB가 막는다.
- 영향: 버전 수정은 항상 새 `character_versions` 행으로 한다. [데이터 모델](DATA_MODEL.md).

## ADR-019: 사전 릴리스 동안 `0001_init`은 재생성한다

- 날짜: 2026-11-29
- 상태: 대체됨 (2026-11-29, [ADR-026](#adr-026-페르소나-삭제는-soft-delete-마이그레이션-0003-옵션-b)): M1 I2에서 첫 전방 마이그레이션 `0003`을 도입하면서 이 정책은 종료되었다. `0001`은 더 이상 재생성하지 않는다.
- 배경: M0 보강에서 FK 인덱스, 복합 FK, CHECK를 반영해야 하는데 사용자 데이터가 없는 사전 릴리스 단계다. 전방 수정 마이그레이션을 쌓으면 초기 스키마가 불필요하게 분산된다.
- 결정: 사용자 데이터가 생기기 전까지는 `0001_init`을 스키마에서 재생성해 정리한다 (생성된 SQL을 직접 고치지 않고 스키마를 고쳐 재생성). 단 이미 적용한 로컬 볼륨은 한 번 리셋해야 한다. 이후(실제 데이터 도입 후)는 전방 수정 마이그레이션만 쓴다. 트리거처럼 스키마로 표현되지 않는 것은 `--custom` 마이그레이션(`0002`)으로 추가한다.
- 검토한 대안: `0002`에 인덱스·제약을 전방 수정으로 추가.
- 선택 이유: 초기 스키마를 한 파일에서 읽을 수 있고 로컬 볼륨 초기화 비용이 거의 없다.
- 영향: 초기 M0 구현 시점에 `0001`을 적용한 DB는 `docker compose down -v` 또는 `docker volume rm lcc_pgdata` 후 재구성한다 ([로컬 실행 가이드](design/RUNBOOK.md)). 이 정책은 첫 실제 데이터가 생기는 시점에 종료된다.

## ADR-020: 공개 저장소 전환: 호스트 포트 환경 변수화, 루프백 바인딩 고정, 웹 설정의 루트 .env 단일 로딩

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 저장소를 누구나 쓸 수 있는 공개 저장소로 전환한다. 호스트 포트가 compose와 vite에 고정되어 있어 사용자의 환경에서 충돌할 때 바꾸기 어렵고, vite의 포트(5173)와 `WEB_DEV_PORT`를 수동으로 맞춰야 했다. 또한 `.gitignore`가 비밀·개인 파일을 충분히 막지 못했고, 커밋 이력에 개인 정보(작성자 이메일, 로컬 절대 경로)가 있었다.
- 결정:
  1. docker-compose.yml의 호스트 포트를 env로 바꾼다: `127.0.0.1:${POSTGRES_HOST_PORT:-15432}:5432`, `127.0.0.1:${KAFKA_HOST_PORT:-19092}:19092`(광고 리스너도 같은 변수), `127.0.0.1:${KAFKA_UI_HOST_PORT:-18080}:8080`. 바인드 주소 `127.0.0.1`은 env로 바꿀 수 없게 고정한다 (보안). `DATABASE_URL` 포트는 `POSTGRES_HOST_PORT`와, `KAFKA_BROKERS` 포트는 `KAFKA_HOST_PORT`와 일치시켜야 한다.
  2. kafka-ui는 `KAFKA_CLUSTERS_0_READONLY: "true"`(읽기 전용)로 두고, 인증이 없으므로 사용 후 `make down`으로 중지한다 ([ADR-017](#adr-017-kafka-ui는-opt-in-compose-프로필-tools)과 함께 적용).
  3. `apps/web/vite.config.ts`는 저장소 루트 `.env`와 `process.env`(우선)만 읽는다. 의미는 api/worker와 같다 (빈 값은 미설정). `.env.local`, `.env.[mode]`는 읽지 않는다. `root`는 `apps/web`으로 고정하고 Vite의 `loadEnv`/`envDir`은 의도적으로 쓰지 않는다 (루트 `.env`에 `NODE_ENV=development`가 있으면 `vite build`가 개발 빌드가 되기 때문 — 코드 리뷰 HIGH 지적). 포트는 `WEB_DEV_PORT`(5173), `WEB_PREVIEW_PORT`(4173), 프록시 대상은 `API_PORT`/`API_HOST`(와일드카드·비루프백은 `127.0.0.1`, `::1`은 `[::1]`). 헬퍼는 `apps/web/vite.env.ts`.
  4. `vite preview`에서는 `/api`를 지원하지 않는다 (api 허용 목록에 preview 포트가 없어 421). `changeOrigin`이나 `allowedHosts`로 우회하지 않는다 ([ADR-016](#adr-016-host-허용-목록과-vite-프록시-changeorigin-false) 유지).
  5. `.gitignore`를 강화한다: `.env`, `.env.*`(`.env.example` 예외), `.envrc`, `*.pem`/`*.key`/`*.p12`/`*.pfx`, `.claude/settings.local.json`, `.idea/`, `.vscode/`, 루트 고정 모델 캐시 패턴.
  6. 문서에서 개인·머신 고유 정보를 제거하고, 공개 전 전체 이력을 **하나의 초기 커밋**으로 합쳐 게시한다 (작성자는 중립 신원, 해시는 문서에 적지 않음). 단계 구분은 `docs/features`에만 남긴다.
  7. 예시 값 규칙: 저장소의 모든 샘플·플레이스홀더 값은 명백한 예시여야 하며 개인 이름을 쓰지 않는다. `.env.example`은 `POSTGRES_USER=example_user`, `POSTGRES_PASSWORD=example_password`, `DATABASE_URL=postgres://example_user:example_password@127.0.0.1:15432/lcc`를 쓰고(앱 DB 이름 `lcc`, `KAFKA_CLIENT_ID=lcc`는 유지), 자격 증명 성격의 키 값에는 `example`이 포함되어야 한다 (`infra-config.test.ts`가 강제). 테스트는 `example-*` 비밀 값, testcontainers용 `example_user`/`example_test_password`, 예약 도메인 `.example`/`.invalid`, 문서용 IP 대역 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24만 쓴다.
- 검토한 대안: Vite `loadEnv`/`envDir` 사용 (`NODE_ENV` 오염으로 배제), preview 프록시에 `changeOrigin: true`/`allowedHosts` 완화 (DNS rebinding 방어 약화로 배제), 바인드 주소 env화 (실수로 외부 노출될 수 있어 배제), 고정 포트 유지.
- 선택 이유: 포트 충돌을 사용자가 `.env` 한 곳에서 해결할 수 있고, web과 api가 같은 값을 읽어 수동 일치 제약이 사라진다. 바인딩을 고정해 설정 실수로 인한 외부 노출을 막는다.
- 영향: 이미 초기화된 Postgres 볼륨은 기존 사용자·비밀번호를 유지하므로 기존 `.env` 값을 유지하거나 `docker compose down -v`(로컬 DB·Kafka 데이터 삭제)로 재초기화해야 한다. `.env.example`과 문서의 환경 변수 목록에 `POSTGRES_HOST_PORT`, `KAFKA_HOST_PORT`, `KAFKA_UI_HOST_PORT`, `WEB_PREVIEW_PORT` 추가. ADR-009의 포트는 기본값이 되었고, ADR-016의 "WEB_DEV_PORT는 vite 하드코딩과 일치" 제약은 대체됨. [공개 저장소 전환 보강](features/2026-11-29-public-release-hardening.md), [로컬 실행 가이드](design/RUNBOOK.md).

## ADR-021: 브랜치 모델(main/develop/feature), 초안 먼저 게시 방식, develop 기본 브랜치

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 공개 저장소 협업을 위해 브랜치·병합·이슈/PR 작성 규칙이 필요하다. GitHub의 닫기 키워드(`Closes #N`)는 기본 브랜치를 대상으로 하는 PR에서만 이슈를 닫는다. 또한 에이전트가 외부에 보이는 쓰기 작업을 임의로 수행하지 않아야 한다.
- 결정:
  1. 브랜치: `main`(릴리스됨), `develop`(통합, GitHub 기본 브랜치), `feature/<short-title>`.
  2. 병합: feature → develop은 Squash and merge, develop → main은 Create a merge commit. 병합은 소유자가 수행한다. (2026-11-29 변경: 사용자가 특정 PR의 병합을 명시적으로 요청하면 Claude가 상태 확인 후 대상 브랜치에 허용된 방식으로 병합하고 바로 로컬 동기화한다. rulesets 우회와 `--admin`은 금지.)
  3. 이슈·PR 본문은 Claude가 루트 `/.drafts/`(gitignore)에 초안으로 작성한다. git push와 `gh` 쓰기 작업은 사용자의 명시적 요청이 있을 때만 수행한다 (소유자 결정 "B").
  4. 병합 후 로컬 동기화와 squash 병합 브랜치 삭제는 MERGED 상태와 `headRefOid`를 확인한 뒤에만 한다.
  5. 소유자가 저장소에서 설정할 항목(기본 브랜치, squash 기본 메시지, 브랜치별 병합 방식 rulesets, Private vulnerability reporting, 브랜치 보호)은 `CLAUDE.md`에 체크리스트로 둔다.
- 검토한 대안: `main`을 기본 브랜치로 두는 단일 흐름(`Closes #N`이 feature PR에서 동작하지 않음), 에이전트가 직접 게시(공개 저장소에 대한 의도치 않은 쓰기 위험).
- 선택 이유: `develop`을 기본 브랜치로 두면 feature PR의 닫기 키워드가 동작한다. 초안 먼저 방식은 공개 전에 소유자가 내용을 확인하게 한다.
- 영향: [GitHub 협업 설정](features/2026-11-29-github-collaboration-setup.md). 소유자 설정은 저장소 생성 후 수행해야 한다.

## ADR-022: 컨텍스트 초과 시 오래된 턴 임시 제외 (M4까지 예외)

- 날짜: 2026-11-29
- 상태: 유효 (M4에서 대체 예정)
- 배경: 기본 원칙은 "요약되지 않은 턴은 잘라내지 않는다"이다. 그러나 계층 요약은 M4에서 도입되므로 M1에는 요약이 없고, 긴 대화가 모델 컨텍스트 예산을 넘으면 요청이 실패한다.
- 결정 (M1 결정 D13): M4 전까지 한시적 예외로, 컨텍스트가 예산을 넘으면 **가장 오래된 턴부터 제외**하고 사용자에게 "오래된 대화 일부가 문맥에서 제외되었습니다" 안내를 표시한다. 제외 대상은 DB에서 삭제하지 않으며(화면에는 그대로 보임) 프롬프트 구성에서만 빠진다.
- 검토한 대안: 요청 거부(대화를 이어갈 수 없음), M1에 간이 요약 도입(M4 설계와 중복).
- 선택 이유: M1에서 긴 대화가 막히지 않게 하되, 잘림이 조용히 일어나지 않도록 사용자에게 알린다.
- 영향: [요구사항](REQUIREMENTS.md)의 "요약되지 않은 턴은 잘라내지 않는다"에 M4까지 예외 주석. M4에서 요약이 도입되면 이 ADR을 `대체됨`으로 표시하고 예외를 제거한다. 컨텍스트 빌더(I5)가 안내 플래그를 반환한다. **I5 구현 (2026-11-30)**: 빌더는 `truncated`, `excludedCount`, `firstIncludedMessageId`를 반환하고 안내 전달(SSE `meta`)은 I6이 한다 ([ADR-034](#adr-034-채팅-컨텍스트-빌더는-순수-함수-고정-슬롯-배치-연속된-최신-구간-예산)).

## ADR-023: 연결 끊김 시 유예 시간 후 생성 중단

- 날짜: 2026-11-29
- 상태: 유효
- 배경: [ARCHITECTURE](ARCHITECTURE.md)는 "클라이언트 연결이 끊겨도 생성은 계속하고 부분 저장"으로, [TESTING](TESTING.md)은 "연결 종료 시 AbortController로 Ollama 스트림까지 끊기는지 통합 테스트(필수)"로 서술해 서로 모순이었다.
- 결정 (M1 결정 D1): 구독자(SSE 연결)가 하나라도 있으면 생성을 계속한다. 구독자가 0이 되면 **유예 시간(환경 변수로 설정, 예시 30초)** 후 Ollama 요청을 `AbortController`로 중단하고, 그때까지의 부분 응답을 `cancelled` 상태로 저장한다. 유예 시간 안에 재연결하면 이어서 받는다(재개).
- 검토한 대안: 연결 끊김 즉시 중단(새로고침·일시적 끊김에도 생성이 날아감), 끊겨도 끝까지 생성(GPU 낭비, 취소 불가).
- 선택 이유: 재개를 가능하게 하면서도 아무도 보지 않는 생성이 무기한 GPU를 쓰지 않는다.
- 영향 (I6a 중간 상태, 2026-11-30): **I6에서는 연결이 끊겨도 생성을 절대 중단하지 않는다.** 구독자 계수·유예 환경 변수·`AbortController` 중단·`cancelled` 부분 저장·필수 통합 테스트는 모두 **I7**이다 ([ADR-035](#adr-035-m1-채팅-생성-수명주기-post가-생성을-시작하고-get-stream은-인메모리-버퍼를-구독한다)). 필수 통합 테스트는 "구독자 0 + 유예 시간 경과 → Ollama 스트림 중단 + 부분 저장"으로 구체화한다. 유예 시간 env 변수는 구현 PR(I6/I7)에서 추가하고 `.env.example`·문서에 반영한다. ARCHITECTURE/TESTING의 해당 서술은 해당 PR에서 이 ADR 기준으로 정리한다. 상세 계획은 [PROJECT_STATUS](PROJECT_STATUS.md)의 M1 계획 참고.

## ADR-024: 변경 요청 가드 (CSRF 방어)

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 첫 변경 엔드포인트(`/api/personas`)가 생기면서 [M0 보강 리뷰의 후속 항목](PROJECT_STATUS.md)이던 CSRF 방어가 필요해졌다. 서버는 로컬 사용자 하나로 동작하고 인증/쿠키가 없으므로, 악성 웹 페이지가 브라우저를 통해 `127.0.0.1`의 api로 교차 출처 요청을 보내는 것(form/text 단순 요청 포함)을 막아야 한다.
- 결정: `apps/api/src/common/mutation-guard.ts`를 Host 허용 목록 훅 바로 다음에 `onRequest` 훅으로 등록한다 (순서 421 → 403/415 → 라우팅). `GET`/`HEAD`/`OPTIONS` 외 모든 메서드, 모든 경로에 적용한다. (1) `Origin`이 있으면 `http://` + `allowedHosts` 항목과 대소문자 무시 정확 일치해야 한다 (`Sec-Fetch-Site`는 보지 않음). (2) `Origin`이 없으면 `Sec-Fetch-Site`가 `same-origin`/`none`일 때만 통과 (헤더 없는 `curl` 거부). (3) 본문이 있으면 미디어 타입이 `application/json`이어야 한다 (아니면 415). 본문이 없으면 `Content-Type`을 요구하지 않으며, 본문 없이 `Content-Type: application/json`을 보내면 Fastify가 400으로 거부한다 (클라이언트 계약). 허용 출처는 `allowedHosts`에서 파생하므로 `.env`/`ServerEnv`는 바뀌지 않는다. 에러 코드 `FORBIDDEN`, `UNSUPPORTED_MEDIA_TYPE`, `NOT_FOUND`, `CONFLICT`를 `@lcc/shared`의 `API_ERROR_CODES`에 추가한다.
- 검토한 대안: 승인된 계획에 별도 대안 기록 없음. 허용 출처를 새 환경 변수로 받는 대신 `allowedHosts`에서 파생하는 방식을 택했다 (`.env`/`ServerEnv` 변경 없음).
- 선택 이유: 라우팅 전에 훅에서 판정하면 경로 접두사 정규화로 우회할 수 없고, 거부된 요청은 본문 파싱과 DB 접근 전에 끝난다. `Origin`/`Sec-Fetch-Site`와 JSON `Content-Type` 요구의 조합으로 form/text 단순 요청을 막는다.
- 영향: `curl` 등 직접 호출은 `Origin` 헤더를 명시해야 한다 ([API 명세](API.md#변경-요청-가드-m1-i2), [로컬 실행 가이드](design/RUNBOOK.md)). 존재하지 않는 경로의 변경 요청은 404가 아니라 403/415를 먼저 받는다. 웹 클라이언트는 본문이 있을 때만 `Content-Type`을 보낸다. [아키텍처](ARCHITECTURE.md), [기능 기록](features/2026-11-29-m1-mutation-guard-personas.md).

## ADR-025: 저장소는 `@lcc/db`에 두고, 기본 유일성은 owner 행 잠금으로 직렬화한다

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 페르소나 CRUD를 위해 저장소 계층이 필요하다. `@lcc/core`는 포트 18개로 고정되어 있고 아키텍처 테스트가 이를 검사한다. 또 "기본 페르소나 1개" 불변식은 `personas_owner_default_uq` 부분 유니크 인덱스가 있지만, 동시에 여러 요청이 기본을 켜면 23505 위반이 날 수 있다.
- 결정: (1) Drizzle 기반 저장소는 `@lcc/db`의 `packages/db/src/repositories/`에 두고 `@lcc/db`에서 export한다. 새 core 포트를 만들지 않는다. 저장소는 owner를 `UserId`로 명시적으로 받고, 예상된 실패는 `Result`(`not_found`, `conflict`)로 돌려준다. api는 DI 토큰 `PERSONA_REPOSITORY`(`DB_CLIENT`에서 생성)와 `CURRENT_USER`(`LOCAL_USER_ID`)를 쓴다. (2) 기본 페르소나를 켜는 쓰기는 트랜잭션 시작 시 owner의 `users` 행을 `FOR NO KEY UPDATE`로 잠가 직렬화한다. `READ COMMITTED`를 전제로 한다. 인덱스 위반(23505, `personas_owner_default_uq`)은 방어적으로 409 `CONFLICT`로 바꾼다. CHECK 위반(23514)과 FK 위반(23503)은 변환하지 않고 500으로 둔다.
- 검토한 대안: `@lcc/core`에 새 포트를 추가하는 방식 (포트 18개를 아키텍처 테스트가 검사하므로 채택하지 않음).
- 선택 이유: 20개 병렬 기본 설정이 500 없이 정확히 1개의 기본을 남기는 것이 수락 기준(AC2.4)이며, owner 행 잠금이 이를 직렬화한다. 저장소를 `@lcc/db`에 두면 testcontainers 통합 테스트로 DB 동작을 직접 검증할 수 있다.
- 영향: 이후 저장소(캐릭터, 세션)도 같은 위치·패턴을 따른다. 격리 수준을 올리면 이 직렬화를 다시 검토해야 한다. [아키텍처](ARCHITECTURE.md), [데이터 모델](DATA_MODEL.md).

## ADR-026: 페르소나 삭제는 soft delete (마이그레이션 `0003`, 옵션 B)

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 계획은 페르소나 하드 삭제였으나, 소유자가 [D11](REQUIREMENTS.md#m1-동작-결정)(소프트 삭제, 즉시 숨김, 복원 없음)에 맞춰 soft delete로 바꾸라고 결정했다 (소유자 승인). soft delete는 행을 지우지 않으므로 `chat_sessions.persona_id`의 FK `ON DELETE SET NULL`이 동작하지 않는다.
- 결정: `0003_personas_soft_delete`(drizzle-kit 생성, 전방 전용)로 `personas.deleted_at`, 부분 인덱스 `personas_owner_created_idx`, CHECK `personas_deleted_not_default_check`(삭제됨 → 기본 아님)를 추가한다. **옵션 B**: 기존 부분 유니크 인덱스 `personas_owner_default_uq`는 유지하고 CHECK를 함께 둔다 (인덱스를 활성 행으로 한정해 다시 만들지 않는다). 삭제는 한 트랜잭션에서 `deleted_at` 설정 + `is_default=false` + 이 페르소나를 쓰던 `chat_sessions.persona_id`(삭제된 대화 포함)를 앱이 `NULL`로 만든다. 삭제된 페르소나에 대한 `PATCH`/`DELETE`는 404, 목록에서는 제외되며 복원은 없다. **I4 요구사항**: 세션 생성 트랜잭션에서 페르소나를 `SELECT ... FOR SHARE`(`deleted_at IS NULL` 조건)로 잠그고 연결해야 한다. `FOR KEY SHARE`는 soft delete의 `UPDATE`(키 컬럼을 바꾸지 않음)와 충돌하지 않아 충분하지 않다.
- 검토한 대안: 하드 삭제(원래 계획, D11과 불일치), 옵션 A(소유자 승인 시 옵션 B와 비교해 B 선택. 인덱스 `personas_owner_default_uq`를 바꾸는 방식).
- 선택 이유: 옵션 B는 기존 인덱스를 유지하고 컬럼·인덱스·CHECK만 추가해 마이그레이션이 단순하며, CHECK가 "삭제된 기본 페르소나"를 DB 수준에서 막는다. 세션 연결 해제는 같은 트랜잭션에서 앱이 수행해 동작이 명시적이다.
- 영향: `0001` 재생성 정책이 끝난다 ([ADR-019](#adr-019-사전-릴리스-동안-0001_init은-재생성한다) 대체됨). 로컬 롤백은 수동이며 되돌리면 soft delete된 페르소나가 비기본으로 되살아난다 ([데이터 모델](DATA_MODEL.md)). 물리 삭제는 M7 Purger가 담당한다. ~~I4는 위 `FOR SHARE` 요구와 경쟁 테스트를 구현해야 한다.~~ **구현됨 (I4, 2026-11-29)**: 세션 생성이 페르소나를 단일 테이블 `FOR SHARE`로 잠그고 생성 대 삭제 경쟁 테스트(결정적 잠금 순서, 20쌍 동시 실행)가 있다 ([ADR-031](#adr-031-세션-생성-잠금캐릭터--페르소나-for-share와-오류-우선순위)). [기능 기록](features/2026-11-29-m1-mutation-guard-personas.md).

## ADR-027: 캐릭터 버전 발행 (기준 버전 확인, 잠금, 원자적 생성, 이름은 버전 밖)

- 날짜: 2026-11-29
- 상태: 유효
- 배경: [D7](REQUIREMENTS.md#m1-동작-결정)은 저장할 때마다 새 불변 버전을 발행하고 기준 `version_no` 불일치 시 409로 하라고 정했다. 동시에 같은 캐릭터를 발행하는 요청, 발행과 삭제의 경쟁, 생성 중 실패가 500이나 불완전한 데이터로 이어지면 안 된다. `character_versions`는 0002 트리거 때문에 UPDATE/단독 DELETE가 불가능하다.
- 결정:
  1. **생성은 한 트랜잭션**: `characters` INSERT → 버전 1 INSERT → `characters.current_version_id` UPDATE. 하나라도 실패하면 모두 롤백한다.
  2. **발행**(`READ COMMITTED`, 두 문장): (1) `SELECT id, current_version_id FROM characters WHERE id AND owner AND deleted_at IS NULL FOR NO KEY UPDATE`(단일 테이블, 조인 없음)로 행을 잠가 같은 캐릭터의 발행을 직렬화하고 0행이면 `not_found`. (2) 별도 문장으로 현재 버전의 `version_no`를 읽는다 (새 스냅샷이라 잠금 대기 중 커밋된 버전이 보인다). `version_no`가 `baseVersionNo`와 다르면 `version_conflict`(409, INSERT 없음), 같으면 `baseVersionNo + 1` 버전을 INSERT하고 `current_version_id`와 `updated_at`을 갱신한다. `version_no` 유니크 위반(23505, `character_versions_character_version_no_uq`)은 방어적으로 409로 바꾼다. 활성 캐릭터의 `current_version_id`가 `NULL`이면 불변식 위반으로 500이다.
  3. **잠금 모드는 `FOR NO KEY UPDATE`**: 발행의 `UPDATE`가 키 열을 바꾸지 않으므로 `FOR UPDATE`까지는 필요 없다. `NO KEY UPDATE`는 발행끼리는 직렬화하면서, 자식 행(대화, 버전) INSERT의 FK 검사가 잡는 `FOR KEY SHARE`를 막지 않는다 (DB 리뷰 LOW 반영).
  4. **조인한 `FOR UPDATE`를 쓰지 않는 이유**: `character_versions`를 조인한 채 행을 잠그면, 다른 발행을 기다린 뒤 PostgreSQL이 행을 다시 평가(EvalPlanQual)할 때 옛 버전 행과 더 이상 조인되지 않아 행이 사라진 것처럼 보이고, 409여야 할 요청이 404가 된다. 그래서 잠금(문장 1)과 버전 번호 조회(문장 2)를 분리한다.
  5. **이름은 버전 밖**: `PATCH /api/characters/:id`는 `name`만 바꾸고(버전을 만들지 않음, `updated_at` 갱신) 내용 변경은 `POST .../versions`로만 한다. 이름 변경은 그 캐릭터를 쓰는 모든 기존 세션의 이후 턴에 적용된다 (소유자 결정 Q1a, [D6](REQUIREMENTS.md#m1-동작-결정)과 같은 방식). 따라서 `characters.name`이 버전 없는 필드라서 생기던 "`{{char}}`가 불변 프롬프트에 쓰이는데 이름이 바뀌면 과거 프롬프트를 재현할 수 없다"는 모순은 **이 동작을 수용하는 것으로 해소**한다 (프롬프트 스냅샷 `llm_calls.prompt_snapshot`은 M3에서 따로 남는다).
  6. **`prompt_hash` v1**: 소문자 16진 sha256, 입력은 `JSON.stringify(["lcc.character-prompt.v1", lang, description, personality, scenario, greeting, alternateGreetings, exampleDialogs, systemPrompt, postHistoryInstructions])`의 UTF-8. `name`, `creator_notes`, `source_card`는 제외한다.
  7. **`lang`은 zod로만 검증**한다 (`ko`/`en`/`ja`). DB CHECK와 마이그레이션은 추가하지 않았다 (소유자 승인).
  8. 발행 대 삭제 경쟁은 잠금 대기 후 `not_found`(404), `PATCH` 대 발행은 둘 다 성공한다.
- 검토한 대안: 조인한 `FOR UPDATE` 단일 문장(위 EvalPlanQual 이유로 404 오류), 낙관적 락만 사용(재시도 시 500 가능), `lang` DB CHECK(마이그레이션 필요, 목록 확장 시 전방 마이그레이션이 또 필요).
- 선택 이유: 두 문장 + 행 잠금이 20개 병렬 발행에서 성공 1건과 409 19건을 500 없이 보장한다 (AC5). 이름을 버전 밖에 두면 이름 수정이 버전을 쌓지 않는다.
- 영향: 버전은 상한 없이 누적된다 (선택적으로 변경 없는 발행 단축). 같은 캐릭터의 `current_version_id`와 `chat_sessions.character_version_id`가 같은 캐릭터를 가리킨다는 것은 DB가 보장하지 않으므로 이후 복합 FK 전방 마이그레이션을 검토한다. [API 명세](API.md#캐릭터-m1-i3), [데이터 모델](DATA_MODEL.md#캐릭터-버전-발행-m1-i3), [기능 기록](features/2026-11-29-m1-character-crud.md).

## ADR-028: 삭제된 캐릭터의 대화는 조회 시 조인으로 숨긴다

- 날짜: 2026-11-29
- 상태: 유효
- 배경: [D11](REQUIREMENTS.md#m1-동작-결정)은 캐릭터를 soft delete하면 그 캐릭터의 세션도 숨기라고 정했다. 세션 행의 `deleted_at`을 함께 바꾸면 쓰기가 늘고 삭제된 대화와 "캐릭터 삭제로 숨겨진 대화"를 구분할 수 없다.
- 결정: 캐릭터 삭제는 `characters.deleted_at`(과 `updated_at`)만 쓴다. `chat_sessions.deleted_at`은 바꾸지 않는다. 세션을 읽는 모든 곳은 `characters.deleted_at IS NULL` 조인으로 숨긴다 (페르소나의 `sessionCount`는 이미 이 조인을 쓴다). **I4 요구사항**: 세션 목록·개수 조회마다 이 조인을 포함하고, 세션 생성 트랜잭션에서 캐릭터를 단일 테이블 `SELECT ... FROM characters WHERE id AND owner AND deleted_at IS NULL FOR SHARE`(조인 없음)로 잠근 뒤 **잠금 아래에서 `current_version_id`를 읽어** 세션에 고정한다. 잠금 없이 읽으면 삭제 또는 발행과 경쟁할 수 있다.
- 검토한 대안: 삭제 시 `chat_sessions.deleted_at`을 같이 갱신(쓰기 증가, 의미 혼합), 세션 FK `ON DELETE`(soft delete는 행을 지우지 않아 동작하지 않음).
- 선택 이유: 쓰기가 한 행뿐이고 "사용자가 삭제한 대화"와 "숨겨진 대화"를 구분할 수 있으며, 복원이 생기면(현재 없음) 조인 조건만 풀면 된다.
- 영향: 세션을 읽는 모든 쿼리가 조인 규칙을 지켜야 한다 (I4 이후). **I4에서 구현됨 (2026-11-29)**: 세션 목록·조회·메시지·수정·삭제와 `sessionCount`가 모두 `characters.deleted_at IS NULL` 조건을 적용하고, 생성은 캐릭터 `FOR SHARE` 잠금 아래에서 현재 버전을 읽어 고정한다 ([ADR-031](#adr-031-세션-생성-잠금캐릭터--페르소나-for-share와-오류-우선순위)). 따라서 저장소로 만든 세션은 진행 중인 발행 커밋을 기다린다. `FOR SHARE`는 `FOR NO KEY UPDATE`(발행)·soft delete의 `UPDATE`와 충돌하므로 생성과 삭제·발행이 직렬화된다 ([ADR-026](#adr-026-페르소나-삭제는-soft-delete-마이그레이션-0003-옵션-b)의 페르소나 규칙과 같은 방식). 물리 삭제는 M7 Purger. [데이터 모델](DATA_MODEL.md#캐릭터-버전-발행-m1-i3).

## ADR-029: 토큰 계산은 `@huggingface/tokenizers`, 설치 시점에 고정 다운로드, 런타임은 로컬 전용

- 날짜: 2026-11-29
- 상태: 유효
- 배경: [D14](REQUIREMENTS.md#m1-동작-결정)는 캐릭터 정의가 3000 토큰을 넘으면 경고와 추정치를 보이라고 정했고, 소유자는 서버 측 실제 토크나이저를 선택했다. 설계 문서는 `@huggingface/transformers`를 가리켰으나, 이 패키지는 `onnxruntime-node`(약 300 MB, postinstall), `onnxruntime-web`, `sharp`를 필수로 끌어온다.
- 결정:
  1. 의존성은 **`@huggingface/tokenizers` 0.2.0**(정확한 버전, 순수 JS, 의존성 없음, Apache-2.0, 설치 스크립트 없음)이며 `packages/adapters`에 둔다. `@huggingface/transformers`는 쓰지 않는다. 이 패키지의 타입은 NodeNext에서 `any`로 풀리므로 `hf-tokenizers-bridge.ts`가 export를 `unknown`으로 받아 런타임 검사 후 `Reflect.construct`/`Reflect.apply`로 호출한다 (`as`/`any` 없음).
  2. **런타임 네트워크 없음**. `make tokenizers`(`make setup`이 기본 실행, `SKIP_TOKENIZERS=1`로 생략)가 매니페스트(`packages/adapters/src/tokenizer/manifest.ts`)에 고정된 리비전(40자 커밋)의 파일을 내려받아 sha256과 크기 상한을 검증한 뒤 원자적으로 저장한다 (`<TOKENIZER_CACHE_DIR>/<org>__<name>/<revision>/`, 기본 `./.cache/tokenizers`, gitignore). 매니페스트는 `Qwen/Qwen3-8B`만 담는다 (기본 chat 프로필 `config/models.yaml`). `HF_TOKEN`은 gated 모델에만 쓰며 로그·출력하지 않는다 (현재 gated 항목 없음).
  3. api는 부팅 시 기본 chat 프로필의 토크나이저를 한 번 로드한다. 파일이 없거나 검증에 실패하면 **휴리스틱으로 대체**하고(`method: 'heuristic'`, `tokenizer: null`) `warn`을 한 번 남긴다 (`make tokenizers` 안내, 경로는 워크스페이스 상대). UI는 휴리스틱일 때 "(대략적인 추정)"으로 표시한다.
  4. 코어 포트에서 `TokenCounter`(`modelId`, `count`)를 `Tokenizer`(`countMessages` 포함)에서 분리한다.
  5. 추정은 슬롯 ①의 필드(시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화)만 센다. 플랫폼 규칙과 채팅 템플릿은 제외한다. ~~플랫폼 규칙과 채팅 템플릿은 I5 전까지 제외한다.~~ 대체됨 (2026-11-30, [ADR-034](#adr-034-채팅-컨텍스트-빌더는-순수-함수-고정-슬롯-배치-연속된-최신-구간-예산)): I5 소유자 결정 Q6 = B로 **편집기 추정은 영구히 작성자 필드만 센다**. 플랫폼 템플릿·채팅 템플릿 오버헤드는 컨텍스트 빌더가 세며(모델 컨텍스트 예산용), 편집기의 3000 토큰 경고(D14)에는 더하지 않는다.
- 검토한 대안: `@huggingface/transformers`(위 의존성 비용), 런타임 다운로드(오프라인 불가, 공급망 위험), 글자 수 휴리스틱만 사용(실제 토큰과 차이가 큼, 대체 경로로만 유지).
- 선택 이유: 순수 JS 라이브러리는 설치가 가볍고, 고정 리비전 + sha256 검증으로 재현성과 무결성을 확보하며, 런타임에는 네트워크 없이 동작한다. Python `tokenizers` 대비 13개 입력 13/13 일치로 정확성을 확인했다. 부팅 로드 약 0.2초, 최악 입력 카운트 약 0.1~0.17초, RSS 약 350 MB.
- 영향: [`design/LLM_AND_MODELS.md`](design/LLM_AND_MODELS.md)의 "토큰 계산" 서술을 이 결정으로 갱신했다. 추정은 동기 CPU이므로 스트리밍과 같은 프로세스에서 돌 때 워커 스레드를 검토한다 (I5/I6). 모델을 추가하려면 매니페스트에 리비전과 sha256을 고정해야 한다. `make test`는 네트워크·캐시가 필요 없고, 일치 테스트(`tokenizer-parity.int.test.ts`)는 캐시가 없으면 건너뛴다. [기능 기록](features/2026-11-29-m1-character-crud.md).

## ADR-030: 요청 본문 한도는 코드 상수 4 MiB (전역)

- 날짜: 2026-11-29
- 상태: 유효
- 배경: Fastify 기본 본문 한도는 1 MiB다. 캐릭터 필드 한도(소유자 결정 Q3a)의 최악 본문은 UTF-16 코드 유닛 약 565,080개(이름 80 + 설명 20000 + 성격·시나리오·첫 인사·시스템 프롬프트 각 10000 + 대화 기록 뒤 지시 5000 + 대체 인사 20 × 10000 + 예시 대화 30 × 10000)이며, 한국어는 UTF-8로 약 1.70 MB, 모든 문자가 `\u00XX`로 이스케이프되는 경우 약 3.39 MB다. 1 MiB로는 정상 입력이 413이 된다.
- 결정: `apps/api/src/app.factory.ts`의 `API_BODY_LIMIT_BYTES = 4 * 1024 * 1024`와 `createApiFastifyAdapter()`(`new FastifyAdapter({ bodyLimit })`)로 **전역** 한도를 4 MiB로 올린다. `createApp`과 테스트가 같은 어댑터 생성기를 쓴다. 환경 변수로 노출하지 않는다 (소유자 승인: 코드 상수). 초과하면 413 `PAYLOAD_TOO_LARGE`, 본문 `{ "error": { "code": "PAYLOAD_TOO_LARGE", "message": "Request body is too large" } }`.
- 검토한 대안: 환경 변수(설정 표면 증가, 한도는 스키마와 맞물려 함께 바뀜), 캐릭터 라우트에만 적용(전역 한도 훅 구조가 단순하지 않고 토큰 추정도 같은 크기를 받음), 1 MiB 유지(정상 최악 입력 거부).
- 선택 이유: 최악의 정상 입력 3.39 MB를 수용하면서 상한이 명확하다. 스키마 한도를 바꾸면 이 상수의 계산도 다시 해야 한다.
- 영향: 모든 JSON 엔드포인트가 최대 4 MiB 본문을 받는다. 필드 한도를 늘리면 이 상수를 다시 검토한다. 통합 테스트가 최악 본문 수용과 4 MiB 초과 413을 확인한다. [API 명세](API.md#공통-규칙).

## ADR-031: 세션 생성 잠금(캐릭터 → 페르소나 `FOR SHARE`)과 오류 우선순위

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 세션 생성은 캐릭터의 현재 버전에 고정되고 페르소나를 참조한다. 삭제(soft delete)·발행과 경쟁하면 삭제된 캐릭터·페르소나에 세션이 붙거나 옛 버전에 고정될 수 있다 ([ADR-026](#adr-026-페르소나-삭제는-soft-delete-마이그레이션-0003-옵션-b), [ADR-028](#adr-028-삭제된-캐릭터의-대화는-조회-시-조인으로-숨긴다)이 I4 요구사항으로 남긴 것). 또 여러 실패가 동시에 해당될 때 어떤 응답을 줄지 정해야 클라이언트가 일관되게 처리한다.
- 결정:
  1. `READ COMMITTED` 한 트랜잭션에서 (1) 캐릭터를 단일 테이블 `SELECT id, current_version_id FROM characters WHERE id AND owner_id AND deleted_at IS NULL FOR SHARE`로 잠근다 (조인 없음). (2) **별도 문장**으로 현재 버전(`version_no`, 첫 인사, 대체 인사)을 읽는다. (3) `version_no`가 요청의 `characterVersionNo`와 다르면 409. (4) 고정할 버전에 `greetingIndex`가 없으면 400. (5) 페르소나가 있으면 단일 테이블 `FOR SHARE`로 잠근다 (`FOR KEY SHARE`는 soft delete `UPDATE`와 충돌하지 않아 쓰지 않는다). **잠금 순서는 항상 캐릭터 → 페르소나**이며 반대 순서로 잠그는 경로는 없다.
  2. 오류 우선순위: 스키마 400 → 모델 레지스트리 400(서비스, DB 접근 전) → 404 `Character not found` → 409 `Character version is out of date` → 400 `greetingIndex` → 404 `Persona not found`.
  3. 모든 세션 읽기·변경 경로(목록, 조회, 메시지, 수정·삭제 대상 조회, 개수)는 `chat_sessions.deleted_at IS NULL`과 `characters.deleted_at IS NULL`(조인 또는 `EXISTS`)을 적용한다. 수정은 UPDATE 후 재조회에서 대화가 사라졌으면 500이 아니라 404.
  4. 목록 정렬은 `last_active_at DESC NULLS LAST, id ASC`로 인덱스 `chat_sessions_owner_last_active_idx`의 순서와 맞춘다.
- 검토한 대안: 버전을 조인한 채 `FOR SHARE`(발행을 기다린 뒤 재평가로 행이 사라져 409가 404가 됨, [ADR-027](#adr-027-캐릭터-버전-발행-기준-버전-확인-잠금-원자적-생성-이름은-버전-밖)과 같은 문제), 페르소나 `FOR KEY SHARE`(삭제 중인 페르소나에 세션 연결 가능), 잠금 없이 읽고 FK 오류로 처리(경쟁에서 500 또는 옛 버전 고정), 목록을 drizzle `desc()`로만 정렬(`NULLS FIRST`라 인덱스 순서를 쓰지 못함, DB 리뷰 MEDIUM).
- 선택 이유: 단일 테이블 `FOR SHARE`는 발행·삭제와는 직렬화하면서 다른 생성끼리는 막지 않는다. 버전을 별도 문장으로 읽으면 잠금 대기 중 커밋된 새 버전이 보여 409가 정확하다. 고정 잠금 순서는 데드락(40P01)을 없앤다. 20쌍 동시 경쟁 테스트에서 500과 삭제된 페르소나·캐릭터에 붙은 세션이 없고, 결정적 잠금 순서 테스트와 SQL 텍스트 테스트가 잠금 절을 확인한다.
- 영향: 저장소로 만든 세션은 진행 중인 발행 커밋을 기다린다 (생성과 발행이 직렬화됨). 후속 저장소 쿼리가 세션을 읽을 때 같은 가시성 조건을 따라야 한다. 선택적 DB 제약(`greeting_index >= 0`, `active_leaf_id` 복합 FK)은 후속이다 ([프로젝트 현황](PROJECT_STATUS.md#i4-후속-작업-i4-리뷰qa에서-도출)). [데이터 모델](DATA_MODEL.md#세션-생성조회-m1-i4), [API 명세](API.md#대화세션-m1-i4), [기능 기록](features/2026-11-29-m1-sessions-models.md).

## ADR-032: 첫 인사는 원문 그대로 첫 메시지로 저장하고 매크로는 표시 시점에 치환한다

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 세션을 만들면 선택한 첫 인사가 대화의 첫 메시지가 되어야 한다. 인사에는 `{{char}}`/`{{user}}`가 들어 있고, 캐릭터 이름은 버전 밖이라 바뀔 수 있으며([ADR-027](#adr-027-캐릭터-버전-발행-기준-버전-확인-잠금-원자적-생성-이름은-버전-밖)) 페르소나도 수정될 수 있다 ([D6](REQUIREMENTS.md#m1-동작-결정)). 소유자 결정 Q1 = A.
- 결정:
  1. 첫 인사를 **원문 그대로** `messages`의 첫 행(`role` assistant, `status` complete, `parent_id` NULL, `model_profile_id` NULL, UUIDv7)으로 저장하고 같은 트랜잭션에서 `chat_sessions.active_leaf_id`를 그 메시지로 설정한다. 공백뿐인 첫 인사는 빈 인사로 보고 메시지를 만들지 않으며 `active_leaf_id`는 NULL이다.
  2. `{{char}}`/`{{user}}`는 **표시 시점**에 현재 캐릭터 이름과 페르소나 이름으로 치환한다. 페르소나가 없으면 `{{user}}`는 고정된 캐릭터 버전의 `lang`이 `ko`일 때 "사용자", 그 외 "User".
  3. 치환 함수는 순수 함수 `substituteMacros(text, { char, user })`이며 `macroUserName(personaName | null, lang)`과 함께 **`@lcc/shared`**(`packages/shared/src/macros.ts`)에 둔다. 규칙: 토큰은 대소문자를 구분하지 않고(`{{CHAR}}`, `{{User}}`), **한 번만** 치환하며(치환된 값은 다시 검사하지 않아 이름이 `{{char}}`인 페르소나도 그대로 남는다), `{{ char }}`처럼 공백이 있는 것과 다른 매크로(`{{original}}` 등)는 그대로 둔다. 결과는 평문(HTML 이스케이프·파싱 없음)이고 UI는 텍스트 노드로만 렌더링한다.
  4. API는 원문(제목, 메시지, 미리보기)만 돌려주고 치환은 클라이언트가 한다.
- 검토한 대안: 생성 시점에 치환해 저장(캐릭터·페르소나 이름 변경이 반영되지 않고 원문을 잃음), 서버가 응답에서 치환(API가 표시 문제를 알게 됨, 목록 미리보기마다 조인 증가), 함수를 `@lcc/core`에 배치(`@lcc/web`은 `@lcc/shared`만 의존할 수 있어 웹이 쓸 수 없음).
- 선택 이유: 원문을 보존하면 이름·페르소나 수정(D6, D7)이 이후 표시와 프롬프트에 일관되게 반영된다. `@lcc/shared`에 두면 웹(표시)과 이후 프롬프트 조립(I5)이 같은 함수를 쓴다.
- 영향: I5의 컨텍스트 빌더는 같은 함수와 규칙으로 프롬프트의 첫 인사·캐릭터 정의를 치환해야 한다 (`{{original}}`은 아직 미구현). 목록 미리보기는 서버가 원문 200자로 자른 뒤 웹이 치환하고 120자로 다시 줄인다. [LLM·모델](design/LLM_AND_MODELS.md), [데이터 모델](DATA_MODEL.md#세션-생성조회-m1-i4), [기능 기록](features/2026-11-29-m1-sessions-models.md).

## ADR-033: `/api/models`는 레지스트리 검증 + `HEALTH_TIMEOUT_MS`로 제한된 설치 여부, Ollama 클라이언트는 `OllamaModule`로 공유

- 날짜: 2026-11-29
- 상태: 유효
- 배경: 새 대화와 대화 헤더에서 모델을 고르려면 레지스트리(`config/models.yaml`)의 모델과 설치 여부가 필요하다. Ollama가 꺼져 있어도 세션 생성·수정은 가능해야 한다. 소유자 결정 Q4 = A, [D10](REQUIREMENTS.md#m1-동작-결정).
- 결정:
  1. 세션 생성·수정의 `modelProfileId` 검증은 **레지스트리만** 본다: 존재하고 chat 프로필이며 `chat` 용도여야 한다 (`selectableChatProfile`). 설치 여부는 서버가 검증하지 않고 Ollama에 요청하지 않는다. UI는 알려진 미설치 모델을 비활성화한다.
  2. `GET /api/models`는 Ollama `/api/tags` **한 번**만 호출하며 `HEALTH_TIMEOUT_MS`(기본 2000ms, 새 환경 변수 없음)의 `AbortSignal`과 250ms 여유의 바깥 `withTimeout`으로 제한한다. 실패·시간 초과여도 200, `ollama.status: 'down'`, 모든 `installed: null`. 로그에는 오류 종류만 남긴다.
  3. 새 대화의 기본 모델은 `defaultChatProfileId`(= `defaults.chat`)다. `isDefault`는 `/api/health`와 같은 뜻(chat/summarize/embed 기본 중 하나)이라 UI의 "(기본)" 표시에 쓰지 않는다.
  4. Ollama HTTP 클라이언트는 정적 `OllamaModule`(`apps/api/src/infra/ollama.module.ts`, 토큰 `OLLAMA_HTTP_CLIENT`)이 제공하고 `HealthModule`과 `ModelsModule`이 같은 인스턴스를 쓴다 (`HealthModule`의 `ollamaHttpClientProvider`는 제거됨).
- 검토한 대안: 서버가 설치 여부까지 검증(Ollama 장애 시 세션을 만들 수 없음), 새 환경 변수로 별도 타임아웃(설정 표면 증가), `/api/health`의 `components.ollama.models` 재사용(health는 프로브 집계 응답이며 `purposes`가 없고 장애 시 모델 목록 자체가 없음).
- 선택 이유: 생성이 Ollama 가용성에 의존하지 않고, 설치 확인은 같은 종류의 상태 점검이라 같은 제한 시간을 쓰는 것이 일관된다. 클라이언트 공유는 `OLLAMA_HTTP_CLIENT` 하나만 교체하면 두 모듈의 테스트가 같은 가짜를 쓰게 한다.
- 영향: `HEALTH_TIMEOUT_MS`가 `/api/models`도 제한한다 ([프로젝트 컨텍스트](PROJECT_CONTEXT.md)). `/api/models`는 요청 합치기·속도 제한이 없다 (`/api/health`와 같은 노출 수준, 후속 LOW). ~~설치되지 않은 모델이 선택된 대화의 생성 동작은 I6에서 정한다.~~ **해소됨 (I6, 2026-11-30, 소유자 결정 DQ2 = A)**: 세션의 모델이 `/api/models`에서 알려진 `installed: false`이면 웹은 "보내기"를 비활성화하고 모델 변경 또는 `ollama pull <model>` 안내를 보인다 (I6b). Ollama가 꺼져 있거나 설치 여부를 모르면(`installed: null`) 전송을 허용하며, 실패하면 실패 말풍선이 나온다. **서버는 전송 시 설치 여부를 검사하지 않는다**: 생성 중 Ollama가 HTTP 404를 주면 `model_not_installed`(`ollama pull` 안내)로 처리해 `failed`로 저장한다 ([ADR-035](#adr-035-m1-채팅-생성-수명주기-post가-생성을-시작하고-get-stream은-인메모리-버퍼를-구독한다)). [API 명세](API.md#get-apimodels), [기능 기록](features/2026-11-29-m1-sessions-models.md).

## ADR-034: 채팅 컨텍스트 빌더는 순수 함수, 고정 슬롯 배치, 연속된 최신 구간 예산

- 날짜: 2026-11-30
- 상태: 유효
- 배경: M1 I5는 I6(스트리밍 채팅)이 호출할 프롬프트 조립기를 만든다. 입력은 고정된 캐릭터 버전, 현재 캐릭터 이름, 페르소나, 세션의 모델 프로필 `num_ctx`, 활성 경로 메시지, 토큰 추정기다. 컨텍스트가 넘칠 때의 동작은 [ADR-022](#adr-022-컨텍스트-초과-시-오래된-턴-임시-제외-m4까지-예외)와 [D13](REQUIREMENTS.md#m1-동작-결정)가 정했다. 소유자 결정(2026-11-30, 모두 권장안): Q1 = A 고정 슬롯만으로 예산이 넘치면 타입 있는 `context_overflow` 오류(LLM 호출 없음), Q2 = A 첫 인사도 일반 기록처럼 제외 가능, Q3 = A 메시지 단위 제외(오래된 것부터), Q4 = A 출력 예약 1000 + `maxTokens` 1000, Q5 = A 에이전트가 최소·중립 ko/en/ja 템플릿 초안을 쓰고 소유자가 PR에서 검토(안전 정책 없음), Q6 = B 편집기 추정은 작성자 필드만(영구), Q7 = A 제외 안내는 I6의 SSE `meta`로 한 번 전달(I5는 `excludedCount`, `firstIncludedMessageId` 반환).
- 결정:
  1. **배치**: `apps/api/src/chat-context/{context-builder.ts,platform-templates.ts}`의 순수·동기·결정적 함수 `buildChatContext(input): Result<ChatContext, ContextOverflowError>`. Nest·I/O·로깅·`@lcc/db`/`@lcc/adapters` 런타임 의존 없음 (`@lcc/shared`, `@lcc/core` 타입, `../characters/character-definition-text.js`만 import). `@lcc/core`는 타입 전용이고 포트 18개 테스트가 있으며 `@lcc/shared`는 웹과 공유되므로 두지 않았다.
  2. **슬롯 배치(모든 프로필 공통, 분기 없음)**: `[system ①] [system ② 페르소나가 있을 때] [기록 user/assistant…] [system ⑥] [user ⑦]`를 **각각 별도 메시지**로 만든다. ① = 플랫폼 머리말 + 캐릭터 정의(비어 있지 않은 부분만 `\n\n`으로 연결, 정의는 `buildCharacterDefinitionText`), ② = 페르소나 소개 + 페르소나 설명, ⑥ = 플랫폼 후행 지시 + 캐릭터의 `postHistoryInstructions`(항상 존재), ⑦ = 최신 사용자 메시지. ③ 요약, ⑤ 기억·로어북은 M3 이후다.
  3. **매크로**: [ADR-032](#adr-032-첫-인사는-원문-그대로-첫-메시지로-저장하고-매크로는-표시-시점에-치환한다)의 `substituteMacros`를 **모든 텍스트**(템플릿, 캐릭터 정의, 페르소나 설명, 기록, ⑦)에 한 번씩 적용한다. `{{char}}` = 현재 캐릭터 이름, `{{user}}` = 페르소나 이름 또는 `macroUserName(null, lang)`. 페르소나 이름은 `{{user}}` 치환으로만 들어간다. 첫 인사는 DB에 원문으로 있으므로 기록 안에서 치환된다.
  4. **상태 필터**: 역할이 `user`/`assistant`이고 `status`가 `complete`이거나, `cancelled`이면서 `content.trim() !== ''`인 메시지만 기록 후보다 ([D2, D3](REQUIREMENTS.md#m1-동작-결정)). `failed`, `streaming`, `blocked`, 공백뿐인 `cancelled`, `system` 역할은 제외하며 포함/제외 개수에 세지 않는다. "[중단됨]" 같은 표식은 프롬프트에 넣지 않는다.
  5. **예산 상수** (`context-builder.ts`에서 export): `CONTEXT_OUTPUT_RESERVE_TOKENS` 1000, `CONTEXT_MAX_TOKENS` 1000, `CONTEXT_MESSAGE_OVERHEAD_TOKENS` 8(메시지마다, ChatML 래퍼는 실측 5), `CONTEXT_FIXED_OVERHEAD_TOKENS` 16(프롬프트마다 한 번: 응답 프라이머·`/no_think`), `CONTEXT_UNMATCHED_ESTIMATE_PERCENT` 120. 추정기가 프로필의 토크나이저와 맞지 않으면(`method !== 'tokenizer'` 또는 `tokenizerId !== profile.tokenizer`, 휴리스틱 포함) **본문 토큰만** `ceil(count * 120 / 100)`로 올리고 오버헤드 상수는 그대로 둔다. 메시지 비용 = 본문 추정 + 8.
  6. **예산 계산**: `available = max(0, num_ctx - 1000)`, `fixed = 16 + cost(①) + cost(②) + cost(⑥) + cost(⑦)`. `fixed > available`이면 부분 결과 없이 `{ kind: 'context_overflow', requiredTokens: fixed, availableTokens: available }` 오류다. 아니면 `historyBudget = available - fixed`로 기록 후보를 **최신부터 거꾸로** 담고 **처음으로 들어가지 않는 메시지에서 멈춘다**(연속된 최신 구간, 중간을 건너뛰지 않음). 결과는 `messages`, `truncated`, `includedCount`, `excludedCount`, `firstIncludedMessageId`, `estimatedPromptTokens`(= fixed + 사용), `estimate`(방식·토크나이저 ID·프로필 일치 여부), `numCtx`, `maxTokens`다. 추정기는 고정 슬롯마다 한 번, 기록은 후보를 순회한 만큼(제외되는 첫 메시지 하나 포함)만 부른다.
  7. **플랫폼 템플릿 (D15)**: 언어(고정된 버전의 `lang`)별 `preamble`, `personaIntro`, `postHistory`를 `platform-templates.ts`에 둔다. 문구는 최소·중립이며 안전 정책을 담지 않고 매크로는 `{{char}}`/`{{user}}`만 쓴다. 소유자가 PR에서 문구를 검토한다 (Q5). 한국어 머리말은 코드 리뷰(조사 오류)에 따라 `{{char}}로서만` 대신 `{{char}}의 입장에서만`으로 썼다. 전문은 [LLM·모델](design/LLM_AND_MODELS.md#플랫폼-템플릿-i5-d15).
  8. **① 안정성**: 머리말에 `{{user}}`가 있으므로 ①은 같은 버전, 같은 캐릭터 이름, 같은 `{{user}}` 값(페르소나 이름 또는 언어별 기본값)에서만 바이트 단위로 같다. 대화마다 페르소나가 고정되므로([D6](REQUIREMENTS.md#m1-동작-결정)) **한 대화 안에서는 안정적**이다. 페르소나와 완전히 무관하다고 가정하지 않는다.
  9. **Ollama 템플릿 동작**: `qwen3` 템플릿은 모든 system 메시지를 맨 위 블록에 합친다. 따라서 ⑥은 문자 그대로 "기록 뒤"에 오지 않으며(논리적 슬롯 순서는 유지되나 실제 프롬프트에서는 ①②⑥이 앞쪽), prefix 캐시에는 오히려 유리하다. `gemma3`, `mistral` 템플릿의 처리는 **검증하지 않았다** (후속).
  10. **읽기 경로**: `packages/db`의 `getChatContextSource(owner, sessionId)`는 `REPEATABLE READ`·`READ ONLY` 트랜잭션에서 세션·고정 버전·현재 캐릭터 이름·페르소나·활성 경로를 일관된 스냅샷으로 읽는다. 세션 가시성 규칙을 따르며(삭제된 세션·캐릭터는 `not_found`), `example_dialogs`와 `lang`은 읽을 때 zod로 검증한다. 활성 경로 CTE는 `selectActivePath`로 `listActivePath`와 공유하며, **`CYCLE` 절을 제거하고 `깊이 < 세션 메시지 수` 상한 + 첫 방문(`DISTINCT ON (id) ... ORDER BY id, depth`) 방식으로 바꿨다**: `CYCLE ... USING visited`는 모든 재귀 행에 조상 ID 배열을 저장해 O(n²)였다 (10,000개 사슬 5.6 s / 임시 약 1.9 GB → 62 ms / 약 20 MB, 손상된 순환의 결과는 동일). [데이터 모델](DATA_MODEL.md#채팅-컨텍스트-읽기-m1-i5).
- 검토한 대안: `@lcc/core`에 배치(타입 전용이고 포트 18개 검사 테스트가 있음), `@lcc/shared`에 배치(웹과 공유되는 계약 패키지), `@lcc/adapters`에 배치(어댑터는 외부 시스템 경계), 프로필별 레이아웃 분기(검증된 템플릿이 하나뿐이라 분기 없이 시작), 고정 슬롯이 넘칠 때 일부를 잘라 전송(작성자 정의가 조용히 훼손됨, Q1 = A로 오류), 메시지 쌍 단위 제외(Q3 = A로 개별 메시지), 서브 예산(① ≤ 3000 등)을 코드로 강제(I5에서는 참고용으로만 둠).
- 선택 이유: 순수 함수는 I/O 없이 결정적으로 테스트되고 I6이 입력만 모으면 된다. 최신 연속 구간은 대화 일관성을 지키고 `firstIncludedMessageId` 하나로 UI 안내를 표현한다. 120%와 출력 예약은 비일치 토크나이저·채팅 템플릿의 과소 추정에 대한 안전 여유다. 실제 Qwen3 토크나이저로 잰 추정은 실제 ChatML 토큰 수 이상이었다 (ko 196/177, ko+페르소나 230/195, en 169/144, ja 202/169, 이모지·코드 247/222: 추정/실제).
- 영향: I6은 `getChatContextSource`로 입력을 모으고 `buildChatContext`를 호출한 뒤 `context_overflow`를 사용자용 오류로 바꾸며, `excludedCount > 0`이면 SSE `meta`로 한 번 안내한다 (Q7). 추정은 동기 CPU(측정: 아래 기능 기록)이므로 워커 스레드·① 카운트 캐시 결정은 I6에서 실측과 함께 한다. I6은 추정치와 `prompt_eval_count` **숫자만** 로그에 남기고 프롬프트 본문은 남기지 않는다. 사용자 텍스트의 리터럴 특수 토큰 처리는 I6 보안 리뷰 대상이었고 결과는 [ADR-037](#adr-037-리터럴-특수-토큰은-i6에서-수용하고-m5-카드-가져오기-전에-무력화한다)이다. **I6a 갱신**: 워커 스레드·① 카운트 캐시는 추가하지 않았다 (측정 p95 ≤ 69 ms, [기능 기록](features/2026-11-30-m1-chat-streaming-api.md#ac21-측정)). 제외 안내는 SSE `meta`의 `context.excludedCount`로 전달된다. 로그는 숫자·ID·열거값만 남긴다. 활성 경로 전체 읽기(상한 없음)는 M2/M4에서 키셋·최신순 제한 읽기로 바꾼다. [기능 기록](features/2026-11-30-m1-context-builder.md).

## ADR-035: M1 채팅 생성 수명주기: POST가 생성을 시작하고 GET /stream은 인메모리 버퍼를 구독한다

- 날짜: 2026-11-30
- 상태: 유효
- 배경: 기존 설계 문서가 서로 어긋났다. 시퀀스 다이어그램은 `GET /stream`에서 생성을 시작하는 것으로, 본문은 `POST`에서 시작하는 것으로 서술했다. 또 SSE 이벤트에 `cancelled`가 없었고, "한 트랜잭션"에 outbox·Safety·lease가 섞여 있었으며(각각 M3·M7·M4), 연결 끊김 처리가 ADR-023과 TESTING 서술 사이에서 충돌했다. I6a는 백엔드와 계약만 구현한다 (웹은 I6b). 소유자 결정 (2026-11-30): D-SPLIT = 두 PR(I6a 백엔드·계약, I6b 웹), DQ1 = A 컨텍스트 초과 시 전송 거부, DQ2 = A 미설치 모델은 UI에서 보내기 비활성화(알 수 없으면 허용), DQ3 = A 최신 50개 + "이전 메시지 더 보기", DQ4 = A 데스크톱 Enter 전송·Shift+Enter 줄바꿈(IME 조합 중에는 전송하지 않음, 터치 기기는 Enter 줄바꿈), DQ5 = A D13 안내는 그 응답 근처에만 일시적으로 `role="status"`.
- 결정:
  1. **생성은 `POST /api/sessions/:id/messages`에서 시작한다.** 검증 → 컨텍스트 빌드 → 전송 트랜잭션(커밋) → 버퍼 `open` → 러너 분리 실행 → 202. `GET /api/generations/:id/stream`은 **구독만** 한다 (offset 0부터 재생 후 실시간).
  2. **`generationId`는 조수 메시지의 UUIDv7과 같다.** 생성은 조수 메시지당 하나이고(M2 재생성은 형제 메시지를 만든다) 별도 컬럼이 필요 없다. 변환은 `@lcc/shared`의 `generationIdForMessage`(런타임 `parse`, `as` 없음). 새로고침 뒤 웹은 `streaming` 리프에서 스트림 URL을 만든다.
  3. **M1 전송 트랜잭션** = 멱등 키 + 사용자 메시지(`complete`) + 조수 메시지(`streaming`, `''`) + `active_leaf_id` + `last_active_at`. **완료 트랜잭션** = 조수 메시지의 `content`/`status`/`prompt_tokens`/`completion_tokens`/`finish_reason`(실패는 부분 `content` + `error_code`). 저장이 SSE 종료 이벤트보다 **먼저**다. outbox(M3), foreground lease(M4), Safety.input/output과 `blocked`(M7)는 M1에 해당 없다.
  4. **SSE 순서**: `meta` → `token` × N → `done` | `error`. `cancelled`(I7)와 `blocked`(M7)는 스키마와 판별 유니온에만 정의하고 I6a는 보내지 않는다. `id:`는 offset(토큰 0..n-1, 종료 이벤트 n)이지만 **`Last-Event-ID`는 I6에서 무시**한다 (재생은 항상 0부터).
  5. **연결 종료 임시 규칙**: I6에서는 구독자가 없어져도 생성을 중단하지 않는다 (러너는 자체 `AbortController`로 타임아웃·종료에만 중단). ADR-023(유예 후 중단, `cancelled` 부분 저장, 구독자 계수, 유예 env, 필수 통합 테스트)은 I7이 구현한다.
  6. **인메모리 버퍼**: `GenerationBuffer` 포트 구현(`InMemoryGenerationBuffer`). 종료 후 60초 보관·퇴거, 생성당 구독자 10명 상한(429). 토큰은 메모리에만 있다. **단일 api 인스턴스 가정**(버퍼·레지스트리·부팅 스윕이 프로세스 로컬)이며 프로덕션 대체는 Redis Streams다.
  7. **오류 코드와 사유**: `GENERATION_ERROR_CODES` = `ollama_unavailable`, `model_not_installed`(HTTP 404), `timeout`, `interrupted`, `internal`. 실패는 `messages.status='failed'`와 `error_code`(마이그레이션 `0004`)로 저장해 새로고침 뒤에도 사유가 남는다. 분류: 시작·유휴 타임아웃 → `timeout`, 종료·재시작 → `interrupted`, 연결 실패 → `ollama_unavailable`, 그 외(HTTP 오류·잘못된 응답·스트림 오류·DB 오류) → `internal`.
  8. **타임아웃**: `GENERATION_START_TIMEOUT_MS`(기본 120000, 1000~**300000**: LLM 호출 시작부터 첫 토큰/완료까지, 콜드 로드·Ollama 대기열 포함), `GENERATION_IDLE_TIMEOUT_MS`(기본 60000, 1000~**300000**: 첫 토큰 이후 청크 사이). 상한이 300000인 이유: Node 기본 HTTP 클라이언트(undici)의 `headersTimeout`/`bodyTimeout`이 300초라 그보다 큰 값은 적용되지 않고 `ollama_unavailable`로 잘못 보고된다 (코드 리뷰 CR-3). 첫 토큰 타이머 환경 변수는 처음 `GENERATION_FIRST_TOKEN_TIMEOUT_MS`로 계획했으나 공개 저장소 안전 테스트가 `_TOKEN_` 포함 `.env.example` 키를 자격 증명으로 보므로 `GENERATION_START_TIMEOUT_MS`로 바꿨다 (테스트의 휴리스틱은 완화하지 않음). `SSE_HEARTBEAT_INTERVAL_MS`(기본 15000, 1000~60000)는 `: ping` 주기다.
  9. **종료 동작**: `beforeApplicationShutdown`에서 `shuttingDown` 플래그를 세워 새 전송·구독을 503 `SERVICE_UNAVAILABLE`로 거부하고, 실행 중 생성을 `interrupted`로 중단·저장(최대 3초 대기)한 뒤 열린 SSE 응답을 끝낸다. 종료 후 시작된 러너는 즉시 중단한다 (코드 리뷰 CR-4).
  10. **부팅 스윕**: `onApplicationBootstrap`(listen 전)에서 `streaming` 행을 모두 `failed`/`interrupted`로 바꾼다. 오류는 치명적이지 않다. 살아 있는 생성이 없는 `streaming` 리프는 다음 전송 트랜잭션 안에서도 정리하므로 영구 409가 되지 않는다.
  11. **제공자 출력의 NUL은 제거한다** (U+FFFD 대체가 아님): 러너가 버퍼 추가·DB 저장 전에 제거해 스트림 텍스트와 저장 내용이 같다. PostgreSQL text가 NUL을 저장하지 못해 완료·실패 쓰기가 모두 실패하고 행이 `streaming`으로 남는 문제(보안 리뷰 SEC-1)를 막는다. 실패 저장이 예외로 끝나면 내용 `''`로 한 번 더 시도한다.
  12. **로그**: 생성마다 한 줄 `generation finished`에 숫자·ID·열거값만 (추정 토큰, `prompt_eval_count`, `eval_count`, 비율, 포함/제외 개수, 추정 방식, 소요 시간, 결과 코드). 프롬프트·메시지·캐릭터 텍스트·`Idempotency-Key` 값은 남기지 않는다 (요청 로그의 해당 헤더 값은 `[REDACTED]`).
- 검토한 대안: `GET /stream`에서 생성 시작(기존 시퀀스 다이어그램의 서술, 전송 트랜잭션·멱등성과 분리됨), 별도 `generation` 컬럼(M1에서 조수 메시지와 1:1이라 불필요), EventSource(HTTP 상태를 못 보고 자동 재연결·`Last-Event-ID`가 I7과 얽힘. 웹은 `fetch` 스트리밍 + 손으로 만든 SSE 파서를 I6b에서 쓴다), 종료 시 실행 중 생성을 그대로 둠(`app.close()`가 멈출 수 있음, CR-4), NUL을 U+FFFD로 대체(보안 리뷰가 제안한 대안, 제거가 더 단순하다고 판단).
- 선택 이유: `POST`에서 시작하면 전송 트랜잭션과 멱등성이 한곳에 있고, 재연결·다중 구독자·탭 종료가 생성에 영향을 주지 않는다. 메모리 버퍼는 로컬 단일 인스턴스에서 가장 단순하고 `GenerationBuffer` 포트로 교체 가능하다.
- 영향: [아키텍처](ARCHITECTURE.md#채팅-1턴-흐름-m1-i6a-구현됨-웹-ui는-i6b), [API 명세](API.md), [데이터 모델](DATA_MODEL.md#채팅-스트리밍-스키마-m1-i6a). 서버 재시작 시 진행 중이던 응답은 부분 내용 없이 `interrupted`로 실패한다. api를 둘 이상 띄우면 스트림 404와 오인 스윕이 생긴다. I7이 ADR-023을 구현할 때 `messages_finish_reason_status_check`(완료 행에만 `finish_reason`)를 `cancelled`도 허용하도록 완화해야 할 수 있다. 스트림 구독자가 읽지 않고 버티는 경우 종료는 소켓 닫힘에 의존한다 (5초 안에 종료됨을 통합 테스트가 확인). [기능 기록](features/2026-11-30-m1-chat-streaming-api.md).

## ADR-036: 멱등 키 저장(`idempotency_keys`)과 전송 오류 우선순위

- 날짜: 2026-11-30
- 상태: 유효
- 배경: 같은 메시지를 네트워크 재시도 등으로 두 번 보내도 행과 LLM 호출이 한 번이어야 한다 (설계 §12 `Idempotency-Key`). 저장 테이블은 I2에서 I6으로 미뤄 두었다. 동시에 여러 요청과 경쟁해도 5xx·데드락이 없어야 한다.
- 결정:
  1. **키 형식**: `Idempotency-Key` 헤더 `^[A-Za-z0-9._:-]{8,128}$`. 클라이언트는 메시지를 새로 작성할 때마다 새 키를 만들고 네트워크 재시도에는 같은 키를 쓴다 (웹은 I6b).
  2. **저장**: `idempotency_keys` 테이블, PK `(owner_id, key)`, `request_hash = sha256hex(JSON.stringify(['send-message:v1', sessionId, content]))`, 사용자·조수 메시지 id를 함께 저장. `messages`로의 FK는 없다 (키를 메시지보다 먼저 넣으므로). 사용자·세션 물리 삭제 때 cascade. TTL·정리는 M1에 없다 (후속).
  3. **의미**: 같은 키 + 같은 세션 + 같은 해시 → **200**과 최초 응답과 같은 본문 (새 행·LLM 호출 없음, 생성이 진행 중이어도 200). 같은 키가 다른 세션이나 다른 내용이면 **422** `IDEMPOTENCY_KEY_REUSED`.
  4. **순서와 잠금**: 전송 트랜잭션은 세션 행 `FOR NO KEY UPDATE`를 가장 먼저 잡고, 그 아래에서 키를 새 문장으로 다시 조회한 뒤 `INSERT ... ON CONFLICT (owner_id, key) DO NOTHING`으로 선점한다. 동시 같은 키 20개는 세션 잠금에서 직렬화되어 `created` 1 + `replayed` 19이고 러너는 한 번 시작한다. 같은 키가 다른 세션과 동시에 오면 유니크 항목에서 대기하고 한쪽만 `created`다.
  5. **오류 우선순위** (앞에서 걸리면 그 응답): 훅(421/403/415/413) → 400 헤더·본문·`:id` 검증 → (종료 중이면 503) → 404 세션 → 200 재전송 또는 422 키 재사용 → 409 `GENERATION_IN_PROGRESS` → 422 `MODEL_NOT_AVAILABLE` → 422 `CONTEXT_OVERFLOW` → 409 `CONFLICT`(리프·모델 변경). **400끼리의 순서는 계약이 아니다** (Nest가 파라미터 파이프를 병렬 실행해 실제로는 `:id`가 먼저 보고될 수 있음). 락 이후 같은 판정을 트랜잭션 안에서 다시 한다.
  6. **리프 재검증**: 컨텍스트는 `REPEATABLE READ` 스냅샷에서 읽으므로 낡을 수 있다. 세션 행을 잠근 뒤 `active_leaf_id`와 `model_profile_id`가 스냅샷과 다르면 아무것도 쓰지 않고 409 `CONFLICT`를 돌려준다 (클라이언트는 목록을 새로 읽고 입력을 유지).
  7. **D4(스트리밍 중 전송 차단)**: 활성 리프가 `streaming`이고 살아 있는 생성이면 409 `GENERATION_IN_PROGRESS`. `registry.reserve`를 트랜잭션 전에 호출해 방금 커밋된 리프를 죽은 행으로 오판하지 않는다. 살아 있는 생성이 없는 `streaming` 리프는 같은 트랜잭션에서 `failed`/`interrupted`로 정리한다.
  8. **키 값은 로그에 남기지 않는다.**
- 검토한 대안: `idempotency_keys`에서 `messages`로의 FK(키 행을 메시지보다 먼저 넣으므로 즉시 검사 FK가 실패해 제외).
- 선택 이유: 세션 행 잠금 하나로 같은 세션의 전송을 직렬화하면 멱등 재응답, D4, 리프 재검증이 모두 같은 임계 구역에서 일관되게 판정된다. 잠금 순서가 고정이라 데드락이 없다 (20개 동시 테스트·두 키 경쟁 5회 반복·교차 세션 경쟁 20회 테스트가 5xx와 40P01 없음을 확인).
- 영향: 메시지 물리 삭제(M2)가 생기면 키 행의 id가 오래될 수 있다 (재전송 응답의 id로 스트림이 404이면 웹이 목록을 새로 읽는다, M2에서 재검토). 키 행이 무한히 쌓인다 (대략 10만 건당 약 35 MB, soft delete된 세션의 행은 cascade되지 않음). TTL 정리에는 `created_at` 인덱스가 필요하다 ([프로젝트 현황](PROJECT_STATUS.md#i6a-후속-작업)). [데이터 모델](DATA_MODEL.md#전송-트랜잭션-m1-i6a), [API 명세](API.md#post-apisessionsidmessages).

## ADR-037: 리터럴 특수 토큰은 I6에서 수용하고 M5 카드 가져오기 전에 무력화한다

- 날짜: 2026-11-30
- 상태: 유효
- 배경: 사용자·캐릭터 텍스트에 채팅 템플릿 구분자(예: `<|im_start|>`)가 그대로 들어 있으면 모델 런타임이 제어 토큰으로 해석해 역할 경계를 흔들 수 있다. I5(ADR-034)가 이 결정을 I6 보안 리뷰로 넘겼다. 메시지는 Ollama에 구조화된 `messages[].content`로만 전달된다 (`prompt`/`raw`/`template`/`system`/`keep_alive` 필드 없음).
- 결정: **I6에서는 재작성하지 않고 수용하며 문서화한다.** 로컬 단일 사용자가 모든 텍스트를 직접 작성하므로 공격자가 없다. **M5의 신뢰할 수 없는 카드 가져오기 전에 반드시 닫는다 (hard gate)**: 프롬프트 조립(컨텍스트 빌더) 단계에서 제어 토큰 모양(`/<\|[A-Za-z0-9_]{1,64}\|>/`, `<start_of_turn>`, `<end_of_turn>`, `[INST]`, `[/INST]`, `<s>`, `</s>` 등)의 여는 `<`/`[` 뒤에 U+200B를 넣어 무력화하고 DB에는 원문을 그대로 둔다. 가져오기 시 경고를 표시하고 스텁 테스트를 추가하며 이 ADR을 갱신한다.
- 검토한 대안: I6에서 바로 무력화(원문이 모델에 그대로 가야 한다는 요구와 충돌하고 I6 위협 모델에 필요 없음, 오탐 부작용), 저장 시 변환(원문 손실), 무대응(M5에서 위험).
- 선택 이유: 현재 위협 모델에서 위험이 없고, 가져온 카드가 들어오는 M5에서야 필요해진다. 조립 단계 변환은 저장 데이터를 보존한다.
- 영향: M5 인수 기준에 항목을 추가해야 한다 ([프로젝트 현황](PROJECT_STATUS.md#i6a-후속-작업)). 보안 리뷰(I6a) 결과: `No security blockers`, 로컬 프로세스가 Origin을 위조하는 경우와 전역 스트림 상한 없음은 위협 모델 밖이다.
