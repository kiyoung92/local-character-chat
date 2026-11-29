# API 명세

최종 수정: 2026-11-29

> **구현 상태**: M0에서 `GET /api/health`만 구현되었다. 아래 엔드포인트 표의 나머지는 합의된 목록이며 미구현이다.
>
> 합의된 엔드포인트 목록이다. 요청/응답 스키마 세부는 `packages/shared`의 zod 스키마가 단일 원천이며 M1 이후 구현과 함께 이 문서를 보강한다 (현재 미작성 항목은 `미정`).

## 공통 규칙

- 서버: NestJS (Fastify), `http://localhost:3000`, 경로 접두사 `/api`.
- 인증: 없음. 고정 `local` 사용자(`CurrentUser` 포트).
- 요청/응답 검증: zod + `ZodValidationPipe` (`packages/shared`).
- 메시지 전송은 `Idempotency-Key` 헤더 필수. 중복이면 기존 `generationId` 반환.
- 스트리밍: SSE. `Last-Event-ID`로 재개. 이벤트 순서: `meta` → `token` × N → `done` | `blocked` | `error`.
- 버저닝: URL 버전 없음 (`/api` 접두사만). 페이지네이션: 메시지 목록은 `?before=` 커서 방식 (세부는 M1에서 확정, 미정).
- **CORS 없음**: 브라우저는 Vite dev 서버 프록시(`/api` → `127.0.0.1:3000`)로 접근한다.
- 서버는 기본 `127.0.0.1`에만 바인딩한다 (`API_HOST`).
- **Host 허용 목록 (M0 보강)**: 모든 요청에 `onRequest` 훅이 적용된다. Host 헤더가 허용 목록에 없거나 없으면 라우팅 전에 **421** `MISDIRECTED_REQUEST`로 거부한다 (DNS rebinding 방어). 허용: `127.0.0.1`/`localhost` × (`API_PORT`, `WEB_DEV_PORT`), 루프백 `API_HOST`(IPv6는 `[::1]:포트`)와 `API_PORT`의 조합, 포트가 80이면 포트 없는 형태. 대소문자 무시. `/api/health`를 포함한 모든 경로에 적용. 아키텍처 설명: [아키텍처](ARCHITECTURE.md).
- 브라우저는 Vite 프록시 경유로 접근하며 프록시는 원래 Host를 유지한다 (`changeOrigin: false`).
- CSRF 방어(`Origin`/`Sec-Fetch-Site`, JSON `Content-Type` 요구)는 M1의 첫 변경 엔드포인트와 함께 추가 예정.

### 공통 에러 포맷 (M0 확정)

모든 에러 응답은 `packages/shared`의 `ApiErrorSchema`를 따른다. 본문에 스택 트레이스, DSN, 자격 증명을 싣지 않는다.

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "...", "details": [{ "path": "a.b", "message": "..." }] } }
```

| 코드 | HTTP | 발생 조건 |
|---|---|---|
| `VALIDATION_FAILED` | 400 | `ZodValidationPipe` 검증 실패. `details`에 `{ path(점으로 연결), message }` 목록 |
| `BAD_REQUEST` | 400 | 그 외 잘못된 요청 (`HttpException` 매핑) |
| `NOT_FOUND` | 404 | 존재하지 않는 경로/리소스 |
| `MISDIRECTED_REQUEST` | 421 | Host 헤더가 허용 목록에 없음 (`apps/api/src/common/host-allowlist.ts`). 본문: `{ "error": { "code": "MISDIRECTED_REQUEST", "message": "Request host is not allowed" } }` |
| `INTERNAL` | 500 | 알 수 없는 예외. 스택 없이 일반 메시지 |
| `RESPONSE_VALIDATION_FAILED` | 500 | 서버가 만든 응답이 `@ZodResponse` 스키마와 맞지 않을 때 (서버 버그). 내부에 로그 |

- 구현: `apps/api/src/common` (`ZodValidationPipe`, `ZodResponseInterceptor`, `ApiExceptionFilter`).
- `HttpException`/Fastify 4xx는 상태 코드별로 코드가 매핑된다: 400 `BAD_REQUEST`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 405 `METHOD_NOT_ALLOWED`, 406 `NOT_ACCEPTABLE`, 409 `CONFLICT`, 413 `PAYLOAD_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 422 `UNPROCESSABLE_ENTITY`, 429 `TOO_MANY_REQUESTS`, 그 외 4xx는 `HTTP_ERROR`. 5xx는 `INTERNAL`이며 일반 메시지만 노출한다 (`apps/api/src/common/api-exception.filter.ts`).
- 이미지 제공: `Cache-Control` immutable, `ETag=sha256`, `X-Content-Type-Options: nosniff`.

## 엔드포인트

### 캐릭터

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET/POST | `/api/characters` | 목록 (`?q=` 검색) / 생성 |
| GET/PATCH/DELETE | `/api/characters/:id` | 조회 / 초안 수정 / 삭제 |
| POST | `/api/characters/:id/versions` | 버전 게시 |
| POST | `/api/characters/import` | Card V2/V3 (JSON/PNG/CHARX) |
| GET | `/api/characters/:id/export` | 카드 내보내기 |
| CRUD | `/api/characters/:id/lorebook` | 로어북 |
| CRUD | `/api/personas` | 페르소나 |

### 세션·메시지

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET/POST | `/api/sessions` | 목록 / 생성 (인사말 선택) |
| GET/PATCH/DELETE | `/api/sessions/:id` | 조회 / 모델·리랭크 모드 변경 / 삭제 |
| GET | `/api/sessions/:id/messages` | 활성 경로 (`?before=`) |
| POST | `/api/sessions/:id/messages` | 전송 → `{ generationId }` (`Idempotency-Key` 필수) |
| GET | `/api/generations/:id/stream` | SSE (`Last-Event-ID` 재개) |
| POST | `/api/generations/:id/cancel` | 중단 |
| POST | `/api/messages/:id/regenerate` | 재생성 |
| PATCH | `/api/messages/:id` | 수정 |
| POST | `/api/sessions/:id/branch` | 분기 전환 `{ leafId }` |
| GET | `/api/messages/:id/siblings` | 분기 목록 |

### 기억

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/sessions/:id/memory` | 요약·사실·노트 |
| PATCH/DELETE | `/api/memory/facts/:id` | 사실 수정/삭제 |
| CRUD | `/api/sessions/:id/notes` | 고정 노트 |

### 이미지

| 메서드 | 경로 | 설명 |
|---|---|---|
| POST | `/api/characters/:id/avatar/generations` | 아바타 생성 요청 |
| GET | `/api/image-generations/:id` | 생성 상태·후보 |
| POST | `/api/image-generations/:id/choose` | 후보 선택 |
| POST | `/api/characters/:id/avatar` | 업로드 |
| GET | `/api/blobs/:sha256?variant=` | 이미지 제공 (immutable 캐시) |

### 운영·설정

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/models` | 레지스트리 + 설치 여부 |
| GET/PUT | `/api/settings` | 전역 설정 |
| GET | `/api/debug/turns/:messageId` | 트레이스·파생 작업 상태 |
| GET/POST | `/api/ops/dlq`, `/api/ops/dlq/:id/replay` | DLQ 조회 / 재처리 |
| GET | `/api/health` | Postgres·Kafka·Ollama·리랭커·이미지생성기 상태 |

### GET /api/health

- 인증: 없음 (local 사용자)
- 요청: 파라미터·본문 없음
- 응답: 본문은 항상 `HealthResponseSchema` (`packages/shared/src/health.ts`)
  - **200**: `status`가 `ok` 또는 `degraded`
  - **503**: `status`가 `down` (본문 형식은 동일)
  - 본문 구조
    - `status`: `ok` | `degraded` | `down`
    - `checkedAt`: ISO-8601
    - `components.postgres`, `components.kafka`: `{ status: 'up', latencyMs }` 또는 `{ status: 'down', latencyMs, error: { code, message } }`
    - `components.ollama`: 위와 같은 up/down. up이면 추가로 `version`과 `models[]` (`{ profileId, model, kind: 'chat'|'embed', installed, isDefault }`)
    - `components.reranker`, `components.imageGenerator`: `{ status: 'disabled'|'not-installed'|'up'|'down', provider, detail? }`
  - `error.code`: `TIMEOUT` | `CONNECTION_FAILED` | `INVALID_RESPONSE` | `UNKNOWN`. 프로브 타임아웃으로 중단된 경우는 `TIMEOUT`으로 분류한다. `message`는 짧고 정제되어 DSN·자격 증명·스택을 포함하지 않는다.
- 집계 규칙
  - postgres down → `down` (503)
  - 아니면 kafka down, ollama down, 기본 chat/embed 모델 미설치 중 하나라도 해당 → `degraded` (200)
  - 그 외 `ok` (200)
  - reranker/imageGenerator는 M0에서 집계에 영향 없음
- 프로브: postgres `SELECT 1`; kafka admin `listTopics`(장수명 클라이언트, 실패 시 disconnect 후 다음 체크에서 재연결, 최초 연결 실패도 `TIMEOUT`); ollama `/api/version` + `/api/tags`를 `config/models.yaml`의 ollama 프로파일과 대조; reranker는 M0에서 항상 `disabled`(`provider`는 `RERANKER` 값, noop이 아니면 detail에 "not implemented until M6"); imageGenerator는 models.yaml image 프로파일의 실행 파일 `X_OK` 확인(없으면 `not-installed`, 있으면 `disabled`). 모든 프로브는 병렬이며 각각 `HEALTH_TIMEOUT_MS`(기본 2000ms)로 제한된다.
- 에러: 허용되지 않은 Host이면 421 `MISDIRECTED_REQUEST`, 응답 스키마 위반 시 500 `RESPONSE_VALIDATION_FAILED`, 그 외 버그 시 500 `INTERNAL`
- 예시 (일부 축약, 값은 예시):

```json
{
  "status": "degraded",
  "checkedAt": "2026-11-29T00:00:00.000Z",
  "components": {
    "postgres": { "status": "up", "latencyMs": 3 },
    "kafka": { "status": "down", "latencyMs": 2000, "error": { "code": "TIMEOUT", "message": "..." } },
    "ollama": { "status": "up", "latencyMs": 12, "version": "...", "models": [] },
    "reranker": { "status": "disabled", "provider": "noop" },
    "imageGenerator": { "status": "disabled", "provider": "mflux" }
  }
}
```

### POST /api/sessions/:id/messages

- 인증: 없음 (local 사용자)
- 요청: 본문 스키마 미정. 헤더 `Idempotency-Key` 필수
- 응답: `{ generationId }`
- 에러: 미정
- 예시: 미정

### GET /api/blobs/:sha256

- 요청: `:sha256`은 64 hex 검증, 서버가 파일 경로를 조합 (경로 조작 방지). 쿼리 `variant`는 `original`/`512`/`256`
- 응답: 이미지 바이트, `Cache-Control` immutable, `ETag=sha256`, `nosniff`

그 외 엔드포인트의 상세 항목(`인증`/`요청`/`응답`/`에러`/`예시`)은 구현 시 추가한다.

## 변경 이력

| 날짜 | 변경 |
|---|---|
| 2026-11-29 | 합의된 엔드포인트 목록 최초 작성 (구현 없음) |
| 2026-11-29 | M0: `GET /api/health` 구현, 공통 에러 포맷 `ApiError`와 에러 코드 5종 확정, CORS 없음(Vite 프록시) 명시 |
| 2026-11-29 | M0 보강: Host 허용 목록 도입, 에러 코드 `MISDIRECTED_REQUEST`(421) 추가, `WEB_DEV_PORT` 환경 변수 (이후 vite도 같은 변수를 읽음, [ADR-020](DECISIONS.md)) |
