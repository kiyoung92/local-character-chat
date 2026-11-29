# API 명세

최종 수정: 2026-11-29

> **구현 상태**: `GET /api/health`(M0)와 `/api/personas` CRUD(M1 I2)가 구현되었다. 아래 엔드포인트 표의 나머지는 합의된 목록이며 미구현이다.
>
> 합의된 엔드포인트 목록이다. 요청/응답 스키마 세부는 `packages/shared`의 zod 스키마가 단일 원천이며 M1 이후 구현과 함께 이 문서를 보강한다 (현재 미작성 항목은 `미정`).

## 공통 규칙

- 서버: NestJS (Fastify), `http://localhost:3000`, 경로 접두사 `/api`.
- 인증: 없음. 고정 `local` 사용자(`CurrentUser` 포트).
- 요청/응답 검증: zod + `ZodValidationPipe` (`packages/shared`).
- 메시지 전송은 `Idempotency-Key` 헤더 필수. 중복이면 기존 `generationId` 반환. (저장 테이블은 I6에서 추가한다. I2에서는 도입하지 않았다.)
- 스트리밍: SSE. `Last-Event-ID`로 재개. 이벤트 순서: `meta` → `token` × N → `done` | `blocked` | `error`.
- 버저닝: URL 버전 없음 (`/api` 접두사만). 페이지네이션: 메시지 목록은 `?before=` 커서 방식 (세부는 M1에서 확정, 미정).
- **CORS 없음**: 브라우저는 Vite dev 서버 프록시(`/api` → `127.0.0.1:3000`)로 접근한다.
- 서버는 기본 `127.0.0.1`에만 바인딩한다 (`API_HOST`).
- **Host 허용 목록 (M0 보강)**: 모든 요청에 `onRequest` 훅이 적용된다. Host 헤더가 허용 목록에 없거나 없으면 라우팅 전에 **421** `MISDIRECTED_REQUEST`로 거부한다 (DNS rebinding 방어). 허용: `127.0.0.1`/`localhost` × (`API_PORT`, `WEB_DEV_PORT`), 루프백 `API_HOST`(IPv6는 `[::1]:포트`)와 `API_PORT`의 조합, 포트가 80이면 포트 없는 형태. 대소문자 무시. `/api/health`를 포함한 모든 경로에 적용. 아키텍처 설명: [아키텍처](ARCHITECTURE.md).
- 브라우저는 Vite 프록시 경유로 접근하며 프록시는 원래 Host를 유지한다 (`changeOrigin: false`).
- **변경 요청 가드 (M1 I2, CSRF 방어)**: 아래 "변경 요청 가드" 절 참고. 구현은 `apps/api/src/common/mutation-guard.ts`, 결정은 [ADR-024](DECISIONS.md).

### 변경 요청 가드 (M1 I2)

`GET`/`HEAD`/`OPTIONS`를 제외한 모든 메서드(`POST`/`PUT`/`PATCH`/`DELETE` 등)에 `onRequest` 훅이 적용된다. 순서는 **Host 허용 목록(421) → 변경 요청 가드(403/415) → 라우팅/본문 파싱**이다. 거부 시 라우트 핸들러와 본문 파싱은 실행되지 않으므로 DB 변경이 없다.

판정 순서:

1. 안전한 메서드(`GET`/`HEAD`/`OPTIONS`)는 통과한다 (`/api/health` 포함).
2. `Origin` 헤더가 있으면 앞뒤 공백 제거 후 소문자로 비교해 허용 출처와 **정확히 일치**해야 한다. 허용 출처는 `http://` + `allowedHosts`의 각 항목이다 (예: `http://127.0.0.1:<WEB_DEV_PORT>`). 불일치(`null`, 쉼표 목록, 다른 포트, 다른 호스트)는 403. 이때 `Sec-Fetch-Site`는 보지 않는다.
3. `Origin`이 없으면 `Sec-Fetch-Site`가 `same-origin` 또는 `none`일 때만 통과한다. 그 외(`cross-site`, `same-site`, 헤더 없음)는 403. 따라서 헤더 없는 `curl`은 거부된다.
4. 본문이 있으면(`Transfer-Encoding`이 있거나 `Content-Length`가 있고 `0`이 아님) 미디어 타입(`;` 앞부분, 공백 제거, 소문자)이 `application/json`이어야 한다. 아니면 415. `application/json; charset=utf-8`은 허용한다.
5. 본문이 없는 요청(예: `DELETE`)은 `Content-Type`을 요구하지 않는다.

계약과 주의:

- **클라이언트는 본문이 있을 때만 `Content-Type: application/json`을 보낸다.** 본문 없이 `Content-Type: application/json`만 보내면 Fastify가 빈 JSON 본문으로 보고 400 `BAD_REQUEST`로 거부한다 (`FST_ERR_CTP_EMPTY_JSON_BODY`). 웹 클라이언트(`sendJson`/`sendNoContent`)는 이 규칙을 따른다.
- 모든 경로에 적용한다 (경로 접두사 정규화 우회 방지). 그래서 존재하지 않는 경로의 변경 요청은 404가 아니라 **403/415가 먼저** 반환된다.
- 거부 시 `warn` 로그 `rejected mutation request` (`method`, `origin`, `secFetchSite`, `reason`)를 남기며 값은 안전한 문자만 남기고 64자로 제한한다.
- 허용 출처는 `allowedHosts`에서 파생한다 (`.env` 변경 없음). 웹은 Vite 프록시(동일 출처)로 호출하므로 `http` 스킴만 허용한다.

본문 (거부 응답은 `application/json; charset=utf-8`):

```json
{ "error": { "code": "FORBIDDEN", "message": "Cross-site request rejected" } }
{ "error": { "code": "UNSUPPORTED_MEDIA_TYPE", "message": "Content-Type must be application/json" } }
```

`curl`로 변경 요청을 보내려면 `Origin`을 직접 지정한다 (포트는 `WEB_DEV_PORT`, 기본 5173):

```bash
curl -i -X POST http://127.0.0.1:3000/api/personas \
  -H 'Origin: http://127.0.0.1:<WEB_DEV_PORT>' \
  -H 'Content-Type: application/json' \
  -d '{"name":"예시 페르소나"}'

# 본문 없는 DELETE는 Content-Type 없이 보낸다
curl -i -X DELETE http://127.0.0.1:3000/api/personas/<persona-id> \
  -H 'Origin: http://127.0.0.1:<WEB_DEV_PORT>'
```

### 공통 에러 포맷 (M0 확정)

모든 에러 응답은 `packages/shared`의 `ApiErrorSchema`를 따른다. 본문에 스택 트레이스, DSN, 자격 증명을 싣지 않는다.

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "...", "details": [{ "path": "a.b", "message": "..." }] } }
```

| 코드 | HTTP | 발생 조건 |
|---|---|---|
| `VALIDATION_FAILED` | 400 | `ZodValidationPipe` 검증 실패. `details`에 `{ path(점으로 연결), message }` 목록 |
| `BAD_REQUEST` | 400 | 그 외 잘못된 요청 (`HttpException` 매핑) |
| `FORBIDDEN` | 403 | 변경 요청 가드 거부: `Origin` 불일치 또는 `Origin` 없이 `Sec-Fetch-Site`가 same-origin/none이 아님. 본문 `message`는 `Cross-site request rejected` |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | 본문이 있는데 `Content-Type`이 `application/json`이 아님. `message`는 `Content-Type must be application/json` |
| `NOT_FOUND` | 404 | 존재하지 않는 경로/리소스. 페르소나는 `Persona not found` |
| `CONFLICT` | 409 | 동시 변경 충돌. 페르소나는 `Persona was changed concurrently` (방어적 경로, 아래 참고) |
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
| GET/POST | `/api/personas` | 페르소나 목록 / 생성 (구현됨, M1 I2) |
| PATCH/DELETE | `/api/personas/:id` | 페르소나 수정(기본 설정 포함) / 삭제(soft delete) (구현됨, M1 I2) |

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

### 페르소나 (M1 I2)

스키마 단일 원천은 `packages/shared/src/personas.ts`. 모든 엔드포인트는 현재 사용자(`CurrentUser`, `LOCAL_USER_ID`)로 스코프하며, 변경 요청은 위 "변경 요청 가드"를 먼저 통과해야 한다. 구현: `apps/api/src/personas/*`, 저장소 `packages/db/src/repositories/personas.ts` ([ADR-025](DECISIONS.md), [ADR-026](DECISIONS.md)).

**스키마 규칙**

- `name`: 앞뒤 공백 제거(trim) 후 1~80자. 빈 문자열/공백만 있으면 "이름을 입력하세요.", 80자 초과면 "이름은 80자 이하로 입력하세요.".
- `description`: 문자열, 최대 2000자 (기본값 `''`).
- `name`/`description`에 NUL(`\u0000`)이 있으면 400 `VALIDATION_FAILED`, 메시지 "사용할 수 없는 문자가 포함되어 있습니다." (PostgreSQL text가 NUL을 저장하지 못해 SQLSTATE 22021 → 500이 되던 문제를 경계에서 차단).
- 요청 객체는 strict: 알 수 없는 키는 400 `VALIDATION_FAILED` (`details` path `''`). 이름 중복은 허용한다.
- 수정 요청은 `name`/`description`/`isDefault` 중 **최소 1개**가 있어야 한다 (없으면 "변경할 항목이 없습니다.", path `''`).
- 응답 `Persona`: `id`(UUID), `name`, `description`, `isDefault`, `sessionCount`(삭제되지 않은 캐릭터에 속한, 삭제되지 않은 대화 수), `createdAt`, `updatedAt`(ISO-8601, offset 포함).
- 목록은 삭제되지 않은 페르소나를 `created_at`, `id` 오름차순으로 반환한다.
- 첫 페르소나가 자동으로 기본이 되지 않는다. 기본 페르소나는 사용자당 최대 1개이며, 기본 페르소나를 삭제하면 기본이 없는 상태가 된다.

### GET /api/personas

- 인증: 없음 (local 사용자)
- 요청: 파라미터·본문 없음
- 응답: **200** `{ "items": Persona[] }` (`PersonaListResponseSchema`)
- 에러: 421 허용되지 않은 Host, 500 `INTERNAL`/`RESPONSE_VALIDATION_FAILED`
- 예시:

```json
{ "items": [ { "id": "00000000-0000-4000-8000-000000000001", "name": "예시 페르소나", "description": "", "isDefault": true, "sessionCount": 0, "createdAt": "2026-11-29T00:00:00.000Z", "updatedAt": "2026-11-29T00:00:00.000Z" } ] }
```

### POST /api/personas

- 인증: 없음 (local 사용자). 변경 요청 가드 적용
- 요청: `{ name, description?, isDefault? }` (`CreatePersonaRequestSchema`, `Content-Type: application/json`). `isDefault: true`면 기존 기본 페르소나는 같은 트랜잭션에서 해제된다
- 응답: **201** `Persona` (`sessionCount: 0`)
- 에러: 400 `VALIDATION_FAILED`(`details`의 path가 `name`/`description` 등), 403 `FORBIDDEN`, 415 `UNSUPPORTED_MEDIA_TYPE`, 409 `CONFLICT` (`Persona was changed concurrently`, 소유자 행 잠금으로 막히므로 방어적 경로)
- 예시: 요청 `{ "name": "예시 페르소나", "description": "설명", "isDefault": false }` → 201

### PATCH /api/personas/:id

- 인증: 없음 (local 사용자). 변경 요청 가드 적용
- 요청: `:id` UUID, 본문 `{ name?, description?, isDefault? }` (`UpdatePersonaRequestSchema`, 최소 1개). `isDefault: true`는 다른 기본을 해제하고, `false`는 기본 해제
- 응답: **200** `Persona`
- 에러: 400 `VALIDATION_FAILED` (형식이 잘못된 `id`는 path `''`, 본문 위반), 403, 415, **404** `NOT_FOUND` (`Persona not found`: 없는 id 또는 이미 삭제됨), 409 `CONFLICT` (`Persona was changed concurrently`)
- 예시: 요청 `{ "isDefault": true }` → 200

### DELETE /api/personas/:id

- 인증: 없음 (local 사용자). 변경 요청 가드 적용
- 요청: `:id` UUID, 본문 없음 (`Content-Type`을 보내지 않는다)
- 응답: **204** 본문 없음. soft delete: `deleted_at` 설정, `is_default=false`, 이 페르소나를 쓰던 `chat_sessions.persona_id`(삭제된 대화 포함)를 같은 트랜잭션에서 `NULL`로 만든다. 복원 기능은 없다 ([ADR-026](DECISIONS.md))
- 에러: 400 `VALIDATION_FAILED` (형식이 잘못된 `id`), 403, 415, **404** `NOT_FOUND` (`Persona not found`: 없는 id 또는 이미 삭제됨)
- 예시: `DELETE /api/personas/<id>` → 204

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
| 2026-11-29 | M1 I2: 변경 요청 가드(CSRF, 403 `FORBIDDEN`/415 `UNSUPPORTED_MEDIA_TYPE`) 도입, 에러 코드 `FORBIDDEN`/`UNSUPPORTED_MEDIA_TYPE`/`NOT_FOUND`/`CONFLICT`를 공유 상수로 정의, `GET/POST /api/personas`, `PATCH/DELETE /api/personas/:id` 구현 (삭제는 soft delete). `Idempotency-Key` 저장 테이블은 I6로 이동 |
