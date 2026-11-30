# API 명세

최종 수정: 2026-11-30

> **구현 상태**: `GET /api/health`(M0), `/api/personas` CRUD(M1 I2), `/api/characters` CRUD·버전 발행·토큰 추정(M1 I3), `/api/sessions` 생성·목록·조회·수정·삭제와 `GET /api/sessions/:id/messages`, `GET /api/models`(M1 I4)가 구현되었다. 아래 엔드포인트 표의 나머지(메시지 전송·SSE 등)는 합의된 목록이며 미구현이다.
>
> 합의된 엔드포인트 목록이다. 요청/응답 스키마 세부는 `packages/shared`의 zod 스키마가 단일 원천이며 M1 이후 구현과 함께 이 문서를 보강한다 (현재 미작성 항목은 `미정`).

## 공통 규칙

- 서버: NestJS (Fastify), `http://localhost:3000`, 경로 접두사 `/api`.
- 인증: 없음. 고정 `local` 사용자(`CurrentUser` 포트).
- 요청/응답 검증: zod + `ZodValidationPipe` (`packages/shared`).
- 메시지 전송은 `Idempotency-Key` 헤더 필수. 중복이면 기존 `generationId` 반환. (저장 테이블은 I6에서 추가한다. I2에서는 도입하지 않았다.)
- 스트리밍: SSE. `Last-Event-ID`로 재개. 이벤트 순서: `meta` → `token` × N → `done` | `blocked` | `error`.
- 버저닝: URL 버전 없음 (`/api` 접두사만). 페이지네이션: 메시지 목록은 `?before=` 커서 방식으로 예정이며 세부는 I6에서 확정한다. **I4에서는 `?before=`/`?limit=`을 예약만 하고 400으로 거부한다** (`GET /api/sessions/:id/messages` 절 참고). 세션 목록은 `?limit=`(1~200)만 지원한다.
- **CORS 없음**: 브라우저는 Vite dev 서버 프록시(`/api` → `127.0.0.1:3000`)로 접근한다.
- 서버는 기본 `127.0.0.1`에만 바인딩한다 (`API_HOST`).
- **Host 허용 목록 (M0 보강)**: 모든 요청에 `onRequest` 훅이 적용된다. Host 헤더가 허용 목록에 없거나 없으면 라우팅 전에 **421** `MISDIRECTED_REQUEST`로 거부한다 (DNS rebinding 방어). 허용: `127.0.0.1`/`localhost` × (`API_PORT`, `WEB_DEV_PORT`), 루프백 `API_HOST`(IPv6는 `[::1]:포트`)와 `API_PORT`의 조합, 포트가 80이면 포트 없는 형태. 대소문자 무시. `/api/health`를 포함한 모든 경로에 적용. 아키텍처 설명: [아키텍처](ARCHITECTURE.md).
- 브라우저는 Vite 프록시 경유로 접근하며 프록시는 원래 Host를 유지한다 (`changeOrigin: false`).
- **요청 본문 한도 (M1 I3)**: 전역 4 MiB (`API_BODY_LIMIT_BYTES`, 코드 상수, [ADR-030](DECISIONS.md)). 초과하면 413 `PAYLOAD_TOO_LARGE`, 본문 `{ "error": { "code": "PAYLOAD_TOO_LARGE", "message": "Request body is too large" } }`.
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
| `NOT_FOUND` | 404 | 존재하지 않는 경로/리소스. 페르소나는 `Persona not found`, 캐릭터는 `Character not found`, 대화는 `Session not found` |
| `CONFLICT` | 409 | 동시 변경 충돌. 페르소나는 `Persona was changed concurrently` (방어적 경로, 아래 참고). 캐릭터 버전 발행과 대화 생성은 `Character version is out of date` (기준 버전이 현재 버전과 다름, `details` 없음) |
| `PAYLOAD_TOO_LARGE` | 413 | 요청 본문이 4 MiB 초과. `message`는 `Request body is too large` |
| `MISDIRECTED_REQUEST` | 421 | Host 헤더가 허용 목록에 없음 (`apps/api/src/common/host-allowlist.ts`). 본문: `{ "error": { "code": "MISDIRECTED_REQUEST", "message": "Request host is not allowed" } }` |
| `INTERNAL` | 500 | 알 수 없는 예외. 스택 없이 일반 메시지 |
| `RESPONSE_VALIDATION_FAILED` | 500 | 서버가 만든 응답이 `@ZodResponse` 스키마와 맞지 않을 때 (서버 버그). 내부에 로그 |

- 구현: `apps/api/src/common` (`ZodValidationPipe`, `ZodResponseInterceptor`, `ApiExceptionFilter`).
- **5xx 로그 (M1 I3)**: 서버는 5xx를 `{ errName, pgCode?, constraint?, stack(호출 프레임만) }`로만 기록한다. 예외 메시지와 `cause`는 남기지 않는다 (SQL 바인딩 파라미터에 사용자 입력이 들어갈 수 있음). 요청 본문은 로그에 남기지 않는다.
- `HttpException`/Fastify 4xx는 상태 코드별로 코드가 매핑된다: 400 `BAD_REQUEST`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 405 `METHOD_NOT_ALLOWED`, 406 `NOT_ACCEPTABLE`, 409 `CONFLICT`, 413 `PAYLOAD_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 422 `UNPROCESSABLE_ENTITY`, 429 `TOO_MANY_REQUESTS`, 그 외 4xx는 `HTTP_ERROR`. 5xx는 `INTERNAL`이며 일반 메시지만 노출한다 (`apps/api/src/common/api-exception.filter.ts`).
- 이미지 제공: `Cache-Control` immutable, `ETag=sha256`, `X-Content-Type-Options: nosniff`.

## 엔드포인트

### 캐릭터

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET/POST | `/api/characters` | 목록 / 생성 (구현됨, M1 I3. `?q=` 검색은 M5) |
| GET/PATCH/DELETE | `/api/characters/:id` | 조회 / **이름만 수정** (버전 불변, 초안 개념 없음) / 삭제(soft delete) (구현됨, M1 I3) |
| POST | `/api/characters/:id/versions` | 새 불변 버전 발행 (`baseVersionNo` 필수, 불일치 시 409) (구현됨, M1 I3) |
| POST | `/api/characters/token-estimate` | 캐릭터 정의 토큰 추정 (저장 없음) (구현됨, M1 I3) |
| POST | `/api/characters/import` | Card V2/V3 (JSON/PNG/CHARX) |
| GET | `/api/characters/:id/export` | 카드 내보내기 |
| CRUD | `/api/characters/:id/lorebook` | 로어북 |
| GET/POST | `/api/personas` | 페르소나 목록 / 생성 (구현됨, M1 I2) |
| PATCH/DELETE | `/api/personas/:id` | 페르소나 수정(기본 설정 포함) / 삭제(soft delete) (구현됨, M1 I2) |

### 세션·메시지

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET/POST | `/api/sessions` | 목록(`?characterId=`, `?limit=`) / 생성 (인사말 선택) (구현됨, M1 I4) |
| GET/PATCH/DELETE | `/api/sessions/:id` | 조회 / **제목·모델만 수정** (리랭크 모드는 M6 전까지 계약에 없어 400) / 삭제(soft delete) (구현됨, M1 I4) |
| GET | `/api/sessions/:id/messages` | 활성 경로 (구현됨, M1 I4. `?before=`/`?limit=`은 I6 전까지 400) |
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
| GET | `/api/models` | 레지스트리 + 설치 여부 (구현됨, M1 I4) |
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

### 캐릭터 (M1 I3)

스키마 단일 원천은 `packages/shared/src/characters.ts`. 모든 엔드포인트는 현재 사용자(`CurrentUser`)로 스코프하며, 변경 요청은 "변경 요청 가드"를 먼저 통과해야 한다. 구현: `apps/api/src/characters/*`, 저장소 `packages/db/src/repositories/characters.ts` ([ADR-027](DECISIONS.md), [ADR-028](DECISIONS.md)).

**스키마 규칙**

- `name`: trim 후 1~80자 ("이름을 입력하세요." / "이름은 80자 이하로 입력하세요."). 버전이 없는 필드이며 `PATCH`로만 바꾼다.
- 내용 필드(버전에 저장): `description` ≤ 20000자, `personality`·`scenario`·`greeting`·`systemPrompt` 각 ≤ 10000자, `postHistoryInstructions` ≤ 5000자, `alternateGreetings` ≤ 20개, `exampleDialogs` ≤ 30개 (각 항목 ≤ 10000자), `lang` ∈ `ko`/`en`/`ja` (오류 메시지 "언어는 한국어, English, 日本語 중에서 선택하세요."). 문자열 필드는 trim하지 않는다. 한도 초과 메시지 예: "설명은 20000자 이하로 입력하세요.", 타입 오류 예: "설명은 문자열이어야 합니다.".
- 목록 항목은 공백만 있으면 안 된다 (path 예 `alternateGreetings.2`, 메시지 "내용을 입력하거나 이 항목을 삭제하세요."). 항목 한도 초과는 "각 항목은 10000자 이하로 입력하세요.", 개수 초과는 "대체 인사는 최대 20개까지 추가할 수 있습니다." / "예시 대화는 최대 30개까지 추가할 수 있습니다.".
- 모든 문자열(이름, 내용, 목록 항목)에 NUL(`\u0000`) 또는 단독 서러게이트가 있으면 400 "사용할 수 없는 문자가 포함되어 있습니다." (PostgreSQL이 NUL을 저장하지 못해 22021 → 500이 되던 문제를 경계에서 차단).
- 요청 객체는 strict: 알 수 없는 키(`creatorNotes`, `sourceCard`, `tags`, `visibility`, `avatar` 포함)는 400 (`details` path `''`). 형식이 잘못된 `:id`는 400 (path `''`, "Invalid UUID").
- 응답 `Character`: `id`, `name`, `sessionCount`(삭제되지 않은 대화 수), `createdAt`, `updatedAt`, `currentVersion`{`id`, `versionNo`, `lang`, `description`, `personality`, `scenario`, `greeting`, `alternateGreetings`, `exampleDialogs`, `systemPrompt`, `postHistoryInstructions`, `createdAt`}. `promptHash`·`creator_notes`·`source_card`·`visibility`는 응답에 없다.
- 응답 `CharacterSummary`(목록): `id`, `name`, `descriptionPreview`(현재 버전 설명의 앞 200자), `lang`, `versionNo`, `updatedAt`.

### GET /api/characters

- 인증: 없음 (local 사용자)
- 요청: 파라미터·본문 없음 (`?q=`는 M5)
- 응답: **200** `{ "items": CharacterSummary[] }`. 삭제되지 않은 캐릭터를 `updated_at` 내림차순, `id` 오름차순으로 반환한다 (발행하거나 이름을 바꾸면 맨 위로 이동). 페이지네이션은 없다 (M5에서 `?q=`와 함께).
- 에러: 421, 500
- 예시: `{ "items": [ { "id": "00000000-0000-4000-8000-0000000000c1", "name": "예시 캐릭터", "descriptionPreview": "", "lang": "ko", "versionNo": 1, "updatedAt": "2026-11-29T00:00:00.000Z" } ] }`

### POST /api/characters

- 인증: 없음. 변경 요청 가드 적용
- 요청: `{ name, description?, personality?, scenario?, greeting?, alternateGreetings?, exampleDialogs?, systemPrompt?, postHistoryInstructions?, lang? }` (`CreateCharacterRequestSchema`). 생략하면 `''`/`[]`/`'ko'`
- 응답: **201** `Character` (`currentVersion.versionNo` 1, `sessionCount` 0). 캐릭터·버전 1·`current_version_id`가 한 트랜잭션으로 만들어진다
- 에러: 400 `VALIDATION_FAILED`, 403, 413, 415
- 예시: 요청 `{ "name": "예시 캐릭터", "greeting": "안녕하세요." }` → 201

### GET /api/characters/:id

- 인증: 없음
- 요청: `:id` UUID
- 응답: **200** `Character`
- 에러: 400 (형식이 잘못된 id), **404** `NOT_FOUND` (`Character not found`: 없는 id 또는 삭제됨)

### PATCH /api/characters/:id

- 인증: 없음. 변경 요청 가드 적용
- 요청: `{ name }` (`UpdateCharacterRequestSchema`). 이름만 바꾼다. **버전을 만들지 않으며** `updated_at`만 갱신한다. 이름 변경은 이 캐릭터를 쓰는 모든 기존 세션의 이후 턴에 적용된다 ([ADR-027](DECISIONS.md))
- 응답: **200** `Character`
- 에러: 400 (본문이 `{}`이면 path `''` "변경할 항목이 없습니다.", 내용 필드 등 알 수 없는 키도 400), 403, 413, 415, **404**
- 예시: 요청 `{ "name": "새 이름" }` → 200

### DELETE /api/characters/:id

- 인증: 없음. 변경 요청 가드 적용
- 요청: `:id` UUID, 본문 없음 (`Content-Type`을 보내지 않는다)
- 응답: **204**. soft delete (`deleted_at`, `updated_at` 설정). 버전과 대화 행은 그대로이며, 이 캐릭터의 대화는 조회 시 조인으로 숨겨진다 ([ADR-028](DECISIONS.md)). 복원 기능은 없다
- 에러: 400, 403, **404** (이미 삭제됨 포함)

### POST /api/characters/:id/versions

- 인증: 없음. 변경 요청 가드 적용
- 요청: `{ baseVersionNo, description, personality, scenario, greeting, alternateGreetings, exampleDialogs, systemPrompt, postHistoryInstructions, lang }` (`PublishCharacterVersionRequestSchema`, `name`은 받지 않으며 넣으면 알 수 없는 키로 400). **`baseVersionNo`(양의 정수)와 내용 필드 8개, `lang`이 모두 필수**다 (누락 시 400, 예: `baseVersionNo`는 "기준 버전 번호가 필요합니다.")
- 응답: **201** `Character` (`currentVersion.versionNo` = `baseVersionNo + 1`). 이전 버전 행은 그대로 남는다. `baseVersionNo`가 현재 버전 번호와 같을 때만 발행한다
- 에러: 400, 403, 413, 415, **404** (없거나 삭제됨, 대기 중이던 삭제와의 경쟁 포함), **409** `CONFLICT` (`Character version is out of date`: 기준 버전이 현재와 다름. `details` 없음. 클라이언트는 최신 버전을 다시 받아야 한다). 같은 기준으로 동시에 20개를 보내면 성공 1개와 409 19개이며 500은 없다
- 예시: 요청 `{ "baseVersionNo": 1, "description": "...", "personality": "", "scenario": "", "greeting": "", "alternateGreetings": [], "exampleDialogs": [], "systemPrompt": "", "postHistoryInstructions": "", "lang": "ko" }` → 201 (`versionNo` 2)

### POST /api/characters/token-estimate

- 인증: 없음. 변경 요청 가드 적용 (저장하지 않는 계산이라 **200**)
- 요청: `{ systemPrompt?, description?, personality?, scenario?, exampleDialogs? }` (`CharacterTokenEstimateRequestSchema`, 모두 생략 가능). `greeting`/`alternateGreetings`/`postHistoryInstructions`는 알 수 없는 키로 400이다. 필드 한도는 위와 같다
- 응답: **200** `{ tokens, method, tokenizer, budget }`. `method`는 `tokenizer`(실제 토크나이저, `tokenizer`는 예 `Qwen/Qwen3-8B`) 또는 `heuristic`(대략적인 추정, `tokenizer`는 `null`). `budget`은 3000. 세는 대상은 시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화(프롬프트 슬롯 ①)이며 **작성자 필드만 센다. 플랫폼 규칙과 채팅 템플릿은 이 추정에 포함하지 않는다** (I5 소유자 결정 Q6 = B: 영구, 컨텍스트 빌더가 모델 예산용으로 따로 센다, [ADR-029](DECISIONS.md), [ADR-034](DECISIONS.md)). 초과해도 오류가 아니며 저장은 가능하다
- 에러: 400, 403, 413, 415. `GET /api/characters/token-estimate`는 `:id` 경로로 해석되어 400 "Invalid UUID"
- 예시: 요청 `{ "description": "예시 설명" }` → 200 `{ "tokens": 4, "method": "tokenizer", "tokenizer": "Qwen/Qwen3-8B", "budget": 3000 }` (값은 예시)

### 대화(세션) (M1 I4)

스키마 단일 원천은 `packages/shared/src/sessions.ts`. 모든 엔드포인트는 현재 사용자(`CurrentUser`)로 스코프하며, 변경 요청은 "변경 요청 가드"를 먼저 통과해야 한다. 구현: `apps/api/src/sessions/*`, 저장소 `packages/db/src/repositories/sessions.ts` ([ADR-031](DECISIONS.md), [ADR-032](DECISIONS.md), [ADR-033](DECISIONS.md)). 마이그레이션은 없다.

**스키마 규칙**

- 요청 본문과 쿼리는 strict: 알 수 없는 키는 400 `VALIDATION_FAILED` (`details` path `''`). 형식이 잘못된 `:id`는 400 (path `''`).
- `title`: 앞뒤 공백 제거 후 0~80자, 빈 문자열 허용(기본 제목을 뜻함). 80자 초과는 "제목은 80자 이하로 입력하세요.", NUL 또는 단독 서러게이트는 "사용할 수 없는 문자가 포함되어 있습니다.". 기본 제목("<캐릭터 이름> · <생성 시각>")은 서버가 저장하지 않고 클라이언트가 만든다.
- `greetingIndex`: 정수 0~20 (기본 0). 0 = 첫 인사, i ≥ 1 = `alternateGreetings[i - 1]`. 스키마 범위는 20까지이지만 고정되는 버전에 그 번호의 인사가 없으면 별도로 400이다 (아래 오류 우선순위).
- `characterVersionNo`: 양의 정수, 필수 ("캐릭터 버전 번호가 필요합니다."). 클라이언트가 본 현재 버전 번호이며 다르면 409.
- `personaId`: UUID 또는 `null` (생략 = `null` = 페르소나 없음). **서버는 기본 페르소나를 대신 고르지 않는다** (UI가 기본 페르소나를 명시적으로 보낸다).
- `modelProfileId`: 생략하면 `config/models.yaml`의 `defaults.chat`. 레지스트리에 있는 **chat 프로필이고 `chat` 용도**여야 한다. **설치 여부는 보지 않으며 Ollama에 요청하지 않는다** ([ADR-033](DECISIONS.md)).
- 제목·메시지 내용·미리보기는 모두 **원문**이다. `{{char}}`/`{{user}}`는 클라이언트가 표시 시점에 `@lcc/shared`의 `substituteMacros`로 치환한다 ([ADR-032](DECISIONS.md)).
- 응답 `Session`(생성·조회·수정): `id`, `title`(원문, `''`이면 기본 제목), `character`{`id`, `name`}, `characterVersion`{`id`, `versionNo`, `lang`}, `persona`{`id`, `name`} 또는 `null` (페르소나 없음/삭제됨), `modelProfileId`, `greetingIndex`, `lastActiveAt`, `createdAt`.
- 응답 `SessionSummary`(목록 항목): `Session`의 `greetingIndex`를 뺀 필드 + `lastMessagePreview`(활성 경로 마지막 메시지 원문의 앞 **200자**(코드 포인트), 메시지가 없으면 `null`). 웹은 치환 후 120자로 다시 줄여 보여 준다.
- 보이는 대화 = `chat_sessions.deleted_at IS NULL` **그리고** 캐릭터가 삭제되지 않음. 이 조건은 목록·조회·메시지·수정·삭제의 모든 경로에 적용되어, 삭제된 캐릭터의 대화는 404(목록에서는 제외)이다 ([ADR-028](DECISIONS.md)).
- `rerank_mode`는 **M6 전까지 계약에 없다**: 응답에 없고 `PATCH`에 보내면 알 수 없는 키로 400이다. 페르소나도 생성 후 바꿀 수 없다 (`PATCH`에 `personaId`를 보내면 400).

### GET /api/sessions

- 인증: 없음 (local 사용자)
- 요청: 쿼리 `?characterId=<uuid>`(선택), `?limit=<1~200>`(선택, 기본 200). `limit`은 `^[0-9]{1,4}$` 숫자 문자열만 받는다 (`1e1`, 공백, 반복 키로 생긴 배열, 0, 201 이상은 400 "limit은 1~200 사이의 정수여야 합니다."). 알 수 없는 쿼리 키는 400
- 응답: **200** `{ "items": SessionSummary[] }` (`SessionListResponseSchema`). `last_active_at` 내림차순, 같으면 `id` 오름차순. 정렬은 인덱스 `chat_sessions_owner_last_active_idx`의 순서(`DESC NULLS LAST`)와 일치한다 ([데이터 모델](DATA_MODEL.md#세션-생성조회-m1-i4)). 없거나 삭제된 `characterId`로 걸러도 404가 아니라 **빈 목록**이다. 웹: 홈은 `?limit=20`, 캐릭터 상세는 `?characterId=`(limit 없음)
- 에러: 400 `VALIDATION_FAILED`, 421, 500
- 예시: `GET /api/sessions?characterId=00000000-0000-4000-8000-0000000000c1&limit=20` → `{ "items": [ { "id": "00000000-0000-4000-8000-0000000000a1", "title": "", "character": { "id": "00000000-0000-4000-8000-0000000000c1", "name": "예시 캐릭터" }, "characterVersion": { "id": "00000000-0000-4000-8000-0000000000b1", "versionNo": 1, "lang": "ko" }, "persona": null, "modelProfileId": "qwen3-8b", "lastMessagePreview": "{{char}}: 안녕하세요, {{user}}님.", "lastActiveAt": "2026-11-29T00:00:00.000Z", "createdAt": "2026-11-29T00:00:00.000Z" } ] }` (값은 예시, 미리보기는 치환 전 원문)

### POST /api/sessions

- 인증: 없음. 변경 요청 가드 적용
- 요청: `{ characterId, characterVersionNo, personaId?, modelProfileId?, greetingIndex? }` (`CreateSessionRequestSchema`, strict)
- 응답: **201** `Session`. 한 트랜잭션에서 (1) 캐릭터 `FOR SHARE` 잠금 → 현재 버전 확인 → (2) 페르소나 `FOR SHARE` 잠금(있을 때) → (3) 세션 INSERT(현재 버전에 고정, 제목 `''`) → (4) 선택한 첫 인사를 **원문 그대로 첫 메시지**(`role` assistant, `status` complete, `parent_id` NULL, `model_profile_id` NULL, UUIDv7)로 저장하고 `active_leaf_id`를 그 메시지로 설정한다. 첫 인사 텍스트가 비었거나 공백뿐이면 메시지를 만들지 않고 `active_leaf_id`는 `NULL`이다 (빈 말풍선 방지). Ollama를 호출하지 않는다
- 에러 (오류 우선순위, 앞에서 걸리면 그 응답):
  1. 400 `VALIDATION_FAILED` 본문·타입 위반 (스키마, `details`의 path는 필드명)
  2. 400 `modelProfileId`: `{ "path": "modelProfileId", "message": "대화에 사용할 수 없는 모델입니다." }` (레지스트리 검증은 DB 접근 전에 한다)
  3. **404** `Character not found` (없음, 다른 사용자, 삭제됨)
  4. **409** `CONFLICT` `Character version is out of date` (`characterVersionNo`가 잠금 아래에서 읽은 현재 버전과 다름, `details` 없음, 아무것도 쓰지 않음)
  5. 400 `greetingIndex`: `{ "path": "greetingIndex", "message": "선택한 첫 인사가 이 캐릭터 버전에 없습니다." }` (고정할 버전의 인사 수를 넘음)
  6. **404** `Persona not found` (없음, 삭제됨)
  7. 403/415/413/421 (가드·본문 한도, 위의 모든 것보다 앞서 판정)
- 동시성: 발행·캐릭터 삭제·페르소나 삭제와 경쟁해도 500이 나지 않고 데드락(40P01)이 없다. 삭제된 페르소나·캐릭터에 연결된 세션은 만들어지지 않는다. 진행 중인 발행이 있으면 그 커밋까지 기다린 뒤 새 버전 기준으로 판정한다 (따라서 옛 버전 번호는 409)
- 예시: 요청 `{ "characterId": "00000000-0000-4000-8000-0000000000c1", "characterVersionNo": 1, "personaId": null, "greetingIndex": 0 }` → 201 (`modelProfileId`는 `defaults.chat`, `title` `""`)

### GET /api/sessions/:id

- 인증: 없음
- 요청: `:id` UUID
- 응답: **200** `Session`
- 에러: 400 (형식이 잘못된 id), **404** `Session not found` (없음, 다른 사용자, 삭제됨, 캐릭터가 삭제됨)
- 예시: `GET /api/sessions/<id>` → 200

### PATCH /api/sessions/:id

- 인증: 없음. 변경 요청 가드 적용
- 요청: `{ title?, modelProfileId? }` (`UpdateSessionRequestSchema`, strict, 최소 1개: 없으면 400 "변경할 항목이 없습니다.", path `''`). `personaId`, `rerankMode` 등 다른 키는 400. `title: ''`은 기본 제목으로 되돌린다. **`last_active_at`을 바꾸지 않는다**. 모델 변경은 다음 응답부터 적용된다 (D10)
- 응답: **200** `Session` (갱신된 값)
- 에러: 400 `VALIDATION_FAILED`(스키마) → 400 `modelProfileId`("대화에 사용할 수 없는 모델입니다.") → **404** `Session not found` 순. 갱신 문장과 재조회 사이에 캐릭터 soft delete가 커밋되어 대화가 더 이상 보이지 않으면 500이 아니라 404이다
- 예시: 요청 `{ "title": "예시 제목" }` → 200

### DELETE /api/sessions/:id

- 인증: 없음. 변경 요청 가드 적용
- 요청: `:id` UUID, 본문 없음 (`Content-Type`을 보내지 않는다)
- 응답: **204**. soft delete (`deleted_at = now()`). 메시지 행은 그대로 둔다. 복원 기능은 없다 (물리 삭제는 M7 Purger)
- 에러: 400, 403, **404** `Session not found` (이미 삭제됨 포함, 두 번째 삭제는 404)
- 예시: `DELETE /api/sessions/<id>` → 204

### GET /api/sessions/:id/messages

- 인증: 없음
- 요청: `:id` UUID. 쿼리 없음. **`?before=`와 `?limit=`은 I6의 페이지네이션용으로 예약되어 지금은 어떤 쿼리 키든 400 `VALIDATION_FAILED`**이다 (빈 strict 스키마)
- 응답: **200** `{ "items": SessionMessage[] }`. `active_leaf_id`에서 `parent_id`를 따라 루트까지 올라간 **활성 경로**를 루트부터 시간 순으로 돌려준다 (재귀 CTE, 단계마다 같은 세션인지 확인, 깊이를 세션의 메시지 수로 제한해 손상된 순환을 끊고 각 메시지는 첫 방문만 남김, I5에서 `CYCLE` 절을 대체, [데이터 모델](DATA_MODEL.md#채팅-컨텍스트-읽기-m1-i5)). 리프가 없으면 `[]`. I4에서는 많아야 첫 인사 1개다. 항목: `id`, `parentId`, `role`, `content`(원문), `status`, `modelProfileId`(`null`), `createdAt`, `editedAt`. **I6의 페이지네이션 전까지 상한이 없다** (경로 전체를 반환)
- 에러: 400 (형식이 잘못된 id 또는 쿼리), **404** `Session not found`
- 예시: `{ "items": [ { "id": "00000000-0000-7000-8000-0000000000d1", "parentId": null, "role": "assistant", "content": "{{char}}: 안녕하세요, {{user}}님.", "status": "complete", "modelProfileId": null, "createdAt": "2026-11-29T00:00:00.000Z", "editedAt": null } ] }`

### GET /api/models

- 인증: 없음
- 요청: 파라미터·본문 없음
- 응답: **200** `ModelListResponse` (`packages/shared/src/models.ts`): `ollama`{`status`: `up` | `down`}, `defaultChatProfileId`(새 대화의 기본 모델이며 UI의 "(기본)" 표시는 이 값을 쓴다), `items[]`{`profileId`, `model`, `kind`(`chat`|`embed`), `purposes`(chat 프로필의 용도, embed는 `[]`), `installed`(`boolean` 또는 `null`), `isDefault`(`defaults.chat`/`summarize`/`embed` 중 하나가 이 프로필을 가리킴, `/api/health`와 같은 뜻)}. 레지스트리의 Ollama 프로필(chat, embed)만 담는다
- Ollama 호출은 `/api/tags` **하나**이며 `HEALTH_TIMEOUT_MS`(기본 2000ms)로 제한한다 (`AbortSignal` + 클라이언트가 신호를 지키지 못할 때를 위한 250ms 여유의 바깥 시간 제한). **Ollama 장애·시간 초과여도 200**이며 이때 `ollama.status`는 `down`이고 모든 `installed`는 `null`(알 수 없음)이다. 로그에는 오류 종류만 남긴다 (URL·응답 본문 없음). `/api/generate`·`/api/chat` 등 생성 엔드포인트는 호출하지 않는다
- 요청 합치기·속도 제한은 없다 (`/api/health`와 같은 노출 수준, [프로젝트 현황](PROJECT_STATUS.md))
- 에러: 421, 500 `RESPONSE_VALIDATION_FAILED`/`INTERNAL`
- 예시: `{ "ollama": { "status": "down" }, "defaultChatProfileId": "qwen3-8b", "items": [ { "profileId": "qwen3-8b", "model": "qwen3:8b", "kind": "chat", "purposes": ["chat", "summarize"], "installed": null, "isDefault": true } ] }` (값은 예시)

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
| 2026-11-29 | M1 I3: `/api/characters` CRUD(`GET`/`POST`, `GET`/`PATCH`/`DELETE :id`), `POST /api/characters/:id/versions`, `POST /api/characters/token-estimate` 구현. `PATCH`는 이름만 수정하며 "초안 수정" 서술을 삭제(초안 스키마 없음, D7). 전역 본문 한도 4 MiB와 413 `PAYLOAD_TOO_LARGE`, 5xx 로그에서 메시지·`cause` 제외 |
| 2026-11-29 | M1 I4: `GET/POST /api/sessions`, `GET/PATCH/DELETE /api/sessions/:id`, `GET /api/sessions/:id/messages`, `GET /api/models` 구현. 생성은 캐릭터→페르소나 `FOR SHARE` 잠금과 오류 우선순위(400 모델 → 404 캐릭터 → 409 → 400 첫 인사 → 404 페르소나), 첫 인사는 원문 그대로 첫 메시지로 저장. `PATCH`는 제목·모델만(`rerankMode`는 M6까지 400). 메시지 `?before=`/`?limit=`은 I6까지 400. 목록은 `last_active_at DESC NULLS LAST, id ASC`, 미리보기 원문 200자. `/api/models`는 `HEALTH_TIMEOUT_MS`로 제한되고 Ollama 장애 시 `installed: null`. 에러 메시지 `Session not found` 추가, 마이그레이션 없음 |
| 2026-11-30 | M1 I5: **새 엔드포인트 없음**, 계약 변경 없음. 컨텍스트 빌더는 api 내부 함수이며 I6이 호출한다. 토큰 추정 응답의 설명에서 "I5 전까지"를 지우고 작성자 필드만 센다고 확정 (Q6 = B). 활성 경로 조회의 내부 쿼리만 바뀌었다 (결과 동일) |
