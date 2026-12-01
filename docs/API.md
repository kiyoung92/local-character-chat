# API 명세

최종 수정: 2026-11-30

> **구현 상태**: `GET /api/health`(M0), `/api/personas` CRUD(M1 I2), `/api/characters` CRUD·버전 발행·토큰 추정(M1 I3), `/api/sessions` 생성·목록·조회·수정·삭제와 `GET /api/sessions/:id/messages`, `GET /api/models`(M1 I4), **`POST /api/sessions/:id/messages`·`GET /api/generations/:id/stream`·메시지 목록 페이지네이션(M1 I6a, 백엔드·계약, 웹 UI는 I6b)**이 구현되었다. 아래 엔드포인트 표의 나머지(취소·재생성·수정 등)는 합의된 목록이며 미구현이다.
>
> 합의된 엔드포인트 목록이다. 요청/응답 스키마 세부는 `packages/shared`의 zod 스키마가 단일 원천이며 M1 이후 구현과 함께 이 문서를 보강한다 (현재 미작성 항목은 `미정`).

## 공통 규칙

- 서버: NestJS (Fastify), `http://localhost:3000`, 경로 접두사 `/api`.
- 인증: 없음. 고정 `local` 사용자(`CurrentUser` 포트).
- 요청/응답 검증: zod + `ZodValidationPipe` (`packages/shared`).
- 메시지 전송은 `Idempotency-Key` 헤더 필수 (I6a 구현, 저장 테이블 `idempotency_keys`). 같은 키·같은 대화·같은 내용이면 **200**으로 기존 `{ generationId, userMessageId, assistantMessageId }`를 다시 돌려준다 ([ADR-036](DECISIONS.md)).
- 스트리밍: SSE (I6a 구현). **생성은 `POST`에서 시작하고** `GET /api/generations/:id/stream`은 이미 시작된 생성의 메모리 버퍼를 구독만 한다 ([ADR-035](DECISIONS.md)). 이벤트 순서: `meta` → `token` × N → `done` | `error` (`cancelled`는 I7, `blocked`는 M7부터 발생, 스키마만 정의됨). **`Last-Event-ID`는 I6에서 무시한다** (재개는 I7).
- 버저닝: URL 버전 없음 (`/api` 접두사만). 페이지네이션: 메시지 목록은 `?before=<messageId>` 커서 + `?limit=`(1~200, 기본 50)이며 응답에 `nextBefore`가 있다 (I6a, **기존 "전체 경로 반환"에서 바뀐 breaking change**, `GET /api/sessions/:id/messages` 절 참고). 세션 목록은 `?limit=`(1~200)만 지원한다.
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
| `GENERATION_IN_PROGRESS` | 409 | (I6a) 대화에서 이미 응답을 만드는 중. `message`는 "다른 창에서 응답을 만들고 있습니다. 완료된 뒤 다시 보내 주세요." |
| `CONTEXT_OVERFLOW` | 422 | (I6a) 고정 슬롯(캐릭터 설정·페르소나·새 메시지)만으로 모델 컨텍스트를 넘음. 저장·LLM 호출 없음. `message`는 "메시지나 캐릭터 설정이 이 모델에 너무 깁니다. 메시지를 줄이거나 컨텍스트가 더 긴 모델을 선택하세요." |
| `IDEMPOTENCY_KEY_REUSED` | 422 | (I6a) 같은 `Idempotency-Key`가 다른 대화 또는 다른 내용에 이미 쓰임. `message`는 "같은 요청 키가 다른 메시지에 이미 사용되었습니다." |
| `MODEL_NOT_AVAILABLE` | 422 | (I6a) 대화의 모델 프로필이 레지스트리에 더 이상 없거나 chat 용도가 아님. `message`는 "이 대화의 모델을 사용할 수 없습니다. 다른 모델을 선택하세요." |
| `GENERATION_NOT_FOUND` | 404 | (I6a) 모르는·만료된(종료 후 약 60초 뒤 퇴거)·다른 소유자의 `generationId`. `message`는 `Generation not found` |
| `TOO_MANY_REQUESTS` | 429 | (I6a) 한 생성의 SSE 동시 구독자 10명 초과. `message`는 `Too many stream connections` |
| `SERVICE_UNAVAILABLE` | 503 | (I6a) 서버 종료 중에 `POST`·`GET /stream`을 받음. `message`는 "서버가 종료되는 중입니다. 잠시 후 다시 시도하세요." (`/api/health`의 503은 이 코드가 아니라 `HealthResponse` 본문) |
| `MISDIRECTED_REQUEST` | 421 | Host 헤더가 허용 목록에 없음 (`apps/api/src/common/host-allowlist.ts`). 본문: `{ "error": { "code": "MISDIRECTED_REQUEST", "message": "Request host is not allowed" } }` |
| `INTERNAL` | 500 | 알 수 없는 예외. 스택 없이 일반 메시지 |
| `RESPONSE_VALIDATION_FAILED` | 500 | 서버가 만든 응답이 `@ZodResponse` 스키마와 맞지 않을 때 (서버 버그). 내부에 로그 |

- 구현: `apps/api/src/common` (`ZodValidationPipe`, `ZodResponseInterceptor`, `ApiExceptionFilter`).
- **5xx 로그 (M1 I3)**: 서버는 5xx를 `{ errName, pgCode?, constraint?, stack(호출 프레임만) }`로만 기록한다. 예외 메시지와 `cause`는 남기지 않는다 (SQL 바인딩 파라미터에 사용자 입력이 들어갈 수 있음). 요청 본문은 로그에 남기지 않는다.
- `HttpException`/Fastify 4xx는 상태 코드별로 코드가 매핑된다: 400 `BAD_REQUEST`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 405 `METHOD_NOT_ALLOWED`, 406 `NOT_ACCEPTABLE`, 409 `CONFLICT`, 413 `PAYLOAD_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 422 `UNPROCESSABLE_ENTITY`, 429 `TOO_MANY_REQUESTS`, 그 외 4xx는 `HTTP_ERROR`. 5xx는 `INTERNAL`(일반 메시지만 노출)이며 예외로 **503은 `SERVICE_UNAVAILABLE`**이다 (I6a). 서버 종료 중 503은 내부 오류 로그를 남기지 않는다 (`apps/api/src/common/api-exception.filter.ts`).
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
| GET | `/api/sessions/:id/messages` | 활성 경로의 최신 페이지 `{ items, nextBefore }` (구현됨, M1 I4. 페이지네이션 `?before=`/`?limit=`은 M1 I6a) |
| POST | `/api/sessions/:id/messages` | 전송 → 202 `{ generationId, userMessageId, assistantMessageId }` (`Idempotency-Key` 필수, 구현됨, M1 I6a) |
| GET | `/api/generations/:id/stream` | SSE 구독 (구현됨, M1 I6a. `Last-Event-ID` 재개는 I7) |
| POST | `/api/generations/:id/cancel` | 중단 (I7 예정) |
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

> **breaking change (M1 I6a, 2026-11-30)**: 쿼리 없이 호출하면 이제 활성 경로 **전체**가 아니라 **최신 50개**와 `nextBefore`를 돌려준다. `?before=`/`?limit=`은 400이 아니라 허용된다. 응답 항목에 `finishReason`, `errorCode`가 추가되고 응답에 `nextBefore`가 추가되었다. 소비자는 `apps/web`뿐이며 웹은 I6b에서 이 계약에 맞춘다 (I6a 시점의 웹은 첫 페이지만 보며, 첫 인사 하나뿐인 기존 대화에는 차이가 없다).
>
> **I6b (2026-11-30)**: 응답 스키마가 조여졌다. `finishReason`, `errorCode`(항목)와 `nextBefore`(응답)는 **항상 존재하는 필수 필드**이며 값이 없으면 `null`이다 (공유 스키마의 `.default(null)` 제거). 서버는 이미 항상 보냈으므로 와이어 형식은 같고, 필드가 빠진 응답은 웹 클라이언트에서 스키마 오류로 거부된다. 웹은 `?before=`만 쓰고 `limit`은 보내지 않는다 (기본 50).

- 인증: 없음
- 요청: `:id` UUID. 쿼리 (`SessionMessagesQuerySchema`, strict, 알 수 없는 키는 400):
  - `?limit=<1~200>` (선택, 기본 **50**, `^[0-9]{1,4}$` 숫자 문자열만)
  - `?before=<messageId>` (선택): 이 메시지보다 **오래된** 페이지를 요청한다. 활성 경로 위의 메시지여야 한다
- 응답: **200** `{ "items": SessionMessage[], "nextBefore": MessageId | null }`
  - `items`는 요청한 페이지(리프에서 가까운 최신 `limit`개)를 **루트부터 시간 순**으로 정렬한 것이다. 리프가 없으면 `[]`.
  - `nextBefore`: 더 오래된 메시지가 있으면 이 페이지의 **가장 오래된 항목의 id**(다음 요청의 `?before=`로 쓴다), 루트에 닿았으면 `null`.
  - 항목: `id`, `parentId`, `role`, `content`(원문), `status`, `modelProfileId`, `createdAt`, `editedAt`, **`finishReason`**(`stop` | `length` | `null`, 완료된 응답에만), **`errorCode`**(`ollama_unavailable` | `model_not_installed` | `timeout` | `interrupted` | `internal` | `null`, `failed` 행에만). `status`가 `streaming`이면 생성 중이며 `content`는 `''`이다 (토큰은 DB가 아니라 SSE 버퍼에 있다, 완료 시 한 번에 저장).
  - 경로 조회는 재귀 CTE로 리프에서 루트 방향으로 `limit + 1`개까지만 걷고(전체 `count(*)` 없음) 같은 세션인지 단계마다 확인한다 ([데이터 모델](DATA_MODEL.md#메시지-목록-페이지네이션-m1-i6a)).
- 에러: 400 `VALIDATION_FAILED` (형식이 잘못된 id·`limit`·`before`, 알 수 없는 쿼리 키), 400 `before`가 이 대화의 **활성 경로에 없음** (`details`: `{ "path": "before", "message": "이 대화의 메시지 목록에 없는 메시지입니다." }`), **404** `Session not found`. 400끼리 어느 것이 먼저 보고되는지(예: `:id`와 쿼리가 모두 틀린 경우)는 **계약이 아니다**.
- 예시: `GET /api/sessions/<id>/messages?limit=2` → `{ "items": [ { "id": "00000000-0000-7000-8000-0000000000d2", "parentId": "00000000-0000-7000-8000-0000000000d1", "role": "user", "content": "안녕", "status": "complete", "modelProfileId": null, "createdAt": "2026-11-30T00:00:00.000Z", "editedAt": null, "finishReason": null, "errorCode": null }, { "id": "00000000-0000-7000-8000-0000000000d3", "parentId": "00000000-0000-7000-8000-0000000000d2", "role": "assistant", "content": "", "status": "streaming", "modelProfileId": "qwen3-8b", "createdAt": "2026-11-30T00:00:01.000Z", "editedAt": null, "finishReason": null, "errorCode": null } ], "nextBefore": "00000000-0000-7000-8000-0000000000d2" }` (값은 예시). 다음 페이지: `?before=00000000-0000-7000-8000-0000000000d2&limit=2`.

### GET /api/models

- 인증: 없음
- 요청: 파라미터·본문 없음
- 응답: **200** `ModelListResponse` (`packages/shared/src/models.ts`): `ollama`{`status`: `up` | `down`}, `defaultChatProfileId`(새 대화의 기본 모델이며 UI의 "(기본)" 표시는 이 값을 쓴다), `items[]`{`profileId`, `model`, `kind`(`chat`|`embed`), `purposes`(chat 프로필의 용도, embed는 `[]`), `installed`(`boolean` 또는 `null`), `isDefault`(`defaults.chat`/`summarize`/`embed` 중 하나가 이 프로필을 가리킴, `/api/health`와 같은 뜻)}. 레지스트리의 Ollama 프로필(chat, embed)만 담는다
- Ollama 호출은 `/api/tags` **하나**이며 `HEALTH_TIMEOUT_MS`(기본 2000ms)로 제한한다 (`AbortSignal` + 클라이언트가 신호를 지키지 못할 때를 위한 250ms 여유의 바깥 시간 제한). **Ollama 장애·시간 초과여도 200**이며 이때 `ollama.status`는 `down`이고 모든 `installed`는 `null`(알 수 없음)이다. 로그에는 오류 종류만 남긴다 (URL·응답 본문 없음). `/api/generate`·`/api/chat` 등 생성 엔드포인트는 호출하지 않는다
- 요청 합치기·속도 제한은 없다 (`/api/health`와 같은 노출 수준, [프로젝트 현황](PROJECT_STATUS.md))
- 에러: 421, 500 `RESPONSE_VALIDATION_FAILED`/`INTERNAL`
- 예시: `{ "ollama": { "status": "down" }, "defaultChatProfileId": "qwen3-8b", "items": [ { "profileId": "qwen3-8b", "model": "qwen3:8b", "kind": "chat", "purposes": ["chat", "summarize"], "installed": null, "isDefault": true } ] }` (값은 예시)

### POST /api/sessions/:id/messages

사용자 메시지를 저장하고 **생성을 바로 시작한다** (M1 I6a, [ADR-035](DECISIONS.md), [ADR-036](DECISIONS.md)). 응답을 받은 클라이언트는 `GET /api/generations/:id/stream`으로 토큰을 구독한다. 구현: `apps/api/src/chat/*`.

- 인증: 없음 (local 사용자). 변경 요청 가드 적용 (교차 출처 403, JSON이 아니면 415)
- 요청:
  - 헤더 **`Idempotency-Key`** 필수. 형식 `^[A-Za-z0-9._:-]{8,128}$` (예: UUID). 없거나 형식이 틀리면 400 `VALIDATION_FAILED`, `details` path `headers.idempotency-key`. 같은 헤더를 두 번 보내면 Node가 `", "`로 합치므로 형식 오류가 된다. 값은 응답·로그에 되돌려 주지 않는다 (요청 로그에서는 `[REDACTED]`).
  - 본문 `{ "content": string }` (`SendMessageRequestSchema`, strict). `content`는 **원문 그대로 저장**한다 (trim·변환 없음). 공백뿐이거나 비어 있으면 "메시지를 입력하세요.", 10,000자(UTF-16 코드 유닛) 초과는 "메시지는 10000자 이하로 입력하세요.", NUL(`\u0000`)·단독 서러게이트는 "사용할 수 없는 문자가 포함되어 있습니다.", 알 수 없는 키는 400.
  - `:id` UUID.
- 응답:
  - **202** `{ "generationId", "userMessageId", "assistantMessageId" }` (`SendMessageResponseSchema`). `generationId`는 `assistantMessageId`와 **같은 UUID**다 ([ADR-035](DECISIONS.md)). 응답 전에 스트림 버퍼가 열려 있으므로 곧바로 `GET /stream`을 호출해도 404가 나지 않는다.
  - **200** 같은 `Idempotency-Key` + 같은 대화 + 같은 내용의 **재전송**(네트워크 재시도). 본문은 최초 응답과 같고 새 행을 만들지 않으며 LLM을 다시 호출하지 않는다 (생성이 아직 진행 중이어도 200).
- 에러 우선순위 (앞에서 걸리면 그 응답, 거부 시 아무것도 쓰지 않음):
  1. Fastify 훅: 421(Host) → 403/415(변경 요청 가드). 본문 4 MiB 초과는 413
  2. **400** 헤더·본문·`:id` 검증. **셋 중 어느 것이 먼저 보고되는지는 계약이 아니다** (Nest가 파라미터 파이프를 병렬로 실행한다). 단일 오류는 각자의 path로 보고된다
  3. 503 `SERVICE_UNAVAILABLE` (서버 종료 중, 새 전송을 받지 않음)
  4. **404** `NOT_FOUND` `Session not found` (없음, 삭제됨, 캐릭터 삭제됨, 다른 소유자)
  5. 200 재전송 또는 **422** `IDEMPOTENCY_KEY_REUSED`
  6. **409** `GENERATION_IN_PROGRESS` (이 대화에서 생성 중. 다른 키로 보낸 경우)
  7. **422** `MODEL_NOT_AVAILABLE`
  8. **422** `CONTEXT_OVERFLOW` (소유자 결정 DQ1 = A: 전송을 거부한다. 메시지는 저장되지 않으며 LLM도 호출하지 않는다. 클라이언트는 입력한 텍스트를 유지한다)
  9. **409** `CONFLICT` "대화가 다른 곳에서 바뀌었습니다. 최신 메시지를 확인한 뒤 다시 보내 주세요." (컨텍스트를 읽은 뒤 트랜잭션 사이에 활성 리프나 모델이 바뀜. 클라이언트는 목록을 새로 읽고 텍스트를 유지한다)
  - 트랜잭션 안에서도 404/422/409 `GENERATION_IN_PROGRESS`가 다시 판정될 수 있다 (사전 검사 후 상태가 바뀐 경우).
- 동시성: 같은 키로 20개를 동시에 보내도 행은 한 벌이며(202 하나, 나머지 200) 같은 `generationId`다. 서로 다른 키 두 개를 동시에 보내면 202 하나와 409 하나다. 5xx와 데드락(40P01)은 없다.
- 부수 효과 (한 트랜잭션): 사용자 메시지(`complete`, `parent_id` = 이전 활성 리프 또는 `NULL`), 조수 메시지(`streaming`, `content ''`, `model_profile_id` = 전송 시점의 대화 모델), `active_leaf_id` = 조수 메시지, `last_active_at` 갱신, `idempotency_keys` 행. 커밋된 뒤 프로세스 안에서 생성이 시작된다. 같은 트랜잭션의 앞부분에서, 활성 리프가 `streaming`인데 살아 있는 생성이 없으면(서버 재시작으로 끊긴 행) 그 행을 `failed`/`interrupted`로 정리하고 새 전송을 받는다.
- 생성 시작 조건: 컨텍스트는 `getChatContextSource` → `buildChatContext`로 만들고 `history` = 활성 경로(새 사용자 메시지·생성 중인 리프 제외), `latestUserMessage` = `content`다. Ollama에는 구조화된 `messages[]`로만 보낸다 ([LLM·모델](design/LLM_AND_MODELS.md#ollama-apichat-어댑터-m1-i6a-as-built)).
- 예시:

```bash
curl -i -X POST http://127.0.0.1:3000/api/sessions/<session-id>/messages \
  -H 'Origin: http://127.0.0.1:<WEB_DEV_PORT>' \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: example-key-0001' \
  -d '{"content":"안녕하세요"}'
# 202 {"generationId":"<assistant-message-id>","userMessageId":"<user-message-id>","assistantMessageId":"<assistant-message-id>"}
# 같은 요청을 다시 보내면 200 + 같은 본문
```

### GET /api/generations/:id/stream

진행 중이거나 막 끝난 생성의 토큰을 **Server-Sent Events**로 구독한다 (M1 I6a). 이 요청은 생성을 시작하지 않으며 프로세스 메모리의 `GenerationBuffer`를 읽기만 한다 ([ADR-035](DECISIONS.md)). Fastify 라우팅을 거치므로 Host 허용 목록(421)이 적용되고, 안전한 메서드라 변경 요청 가드는 적용되지 않으며, CORS 헤더는 없다.

- 인증: 없음 (local 사용자). 다른 소유자의 생성은 404.
- 요청: `:id`는 `generationId`(= 조수 메시지 UUID). 형식이 틀리면 400 `VALIDATION_FAILED`. `Last-Event-ID` 헤더는 **무시한다** (I6에서는 항상 offset 0부터 재생, 재개는 I7). `HEAD`는 헤더만 돌려주고 즉시 끝난다 (없으면 404).
- 응답 헤더 (200): `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`. CORS 헤더 없음. 압축 없음.
- 응답 본문: 연결마다 **항상 `meta`로 시작**하고(`id:` 없음) 이어서 버퍼의 모든 이벤트를 **offset 0부터 재생**한 뒤 새 이벤트를 실시간으로 이어 준다. 종료 이벤트(`done` 또는 `error`) 뒤에 서버가 응답을 끝낸다. 늦게 붙은 구독자와 여러 구독자는 같은 순서·내용을 받는다.

| 이벤트(`event:`) | `id:` | `data:` (JSON, 스키마는 `packages/shared/src/chat.ts`) | 발생 |
|---|---|---|---|
| `meta` | 없음 | `{ generationId, userMessageId, assistantMessageId, modelProfileId, context: { truncated, excludedCount, firstIncludedMessageId } }` | 모든 연결의 첫 이벤트. `excludedCount > 0`이면 클라이언트가 D13 안내를 한 번 보인다 |
| `token` | offset (0, 1, …) | `{ text }` | 토큰마다. 연결 순서대로의 `text` 이어붙임 = 최종 저장 `content` (NUL은 서버가 제거해 둘이 같다) |
| `done` | 토큰 수 n (마지막 토큰 offset + 1) | `{ finishReason: 'stop' \| 'length', promptTokens: number \| null, completionTokens }` | 정상 종료. **DB 저장이 끝난 뒤** 보낸다 (이 이벤트를 받으면 메시지는 이미 `complete`) |
| `error` | offset | `{ code, message }` (`code` ∈ `ollama_unavailable`, `model_not_installed`, `timeout`, `interrupted`, `internal`; `message`는 한국어) | 실패. **DB에 `failed` + 부분 내용 + `error_code`를 저장한 뒤** 보낸다 |
| `cancelled` | offset | `{}` | **I7부터** 발생. 스키마만 정의되어 I6a는 보내지 않는다 |
| `blocked` | offset | `{ reason }` | **M7부터** 발생. 스키마만 정의, 보내지 않는다 |

- 순서: `meta` → `token` × N → `done` | `error` (| `cancelled`(I7) | `blocked`(M7)).
- 하트비트: `SSE_HEARTBEAT_INTERVAL_MS`(기본 15초)마다 주석 프레임 `: ping`을 보낸다 (이벤트가 아님). 종료 후에는 멈춘다.
- `error` 메시지(한국어): `ollama_unavailable` "Ollama에 연결할 수 없어 응답을 만들지 못했습니다. Ollama가 실행 중인지 확인하세요.", `model_not_installed` "모델 <model>이(가) 설치되어 있지 않습니다. `ollama pull <model>`로 설치하거나 다른 모델을 선택하세요.", `timeout` "응답 시간이 초과되었습니다.", `interrupted` "서버가 다시 시작되어 응답이 중단되었습니다.", `internal` "응답을 만드는 중 오류가 발생했습니다.".
- 스트림이 열리기 전(응답 헤더 전송 전)의 에러는 일반 JSON 에러 본문이다:
  - 400 `VALIDATION_FAILED` 형식이 잘못된 id
  - 404 `GENERATION_NOT_FOUND` 모르는·퇴거된(종료 후 약 60초)·다른 소유자의 id
  - 421 허용되지 않은 Host
  - 429 `TOO_MANY_REQUESTS` 한 생성의 동시 구독자 10명 초과 (11번째)
  - 503 `SERVICE_UNAVAILABLE` 서버 종료 중
- 연결이 끊겨도 **생성은 중단되지 않는다** (I6 임시 규칙, 유예 후 중단은 I7, [ADR-023](DECISIONS.md)). 다시 붙으면 처음부터 재생한다. 종료 후 약 60초가 지나 버퍼에서 퇴거되면 404이며, 이때 클라이언트는 메시지 목록을 새로 읽는다.
- 서버 재시작: 메모리 버퍼는 사라진다. 재시작 시 `streaming`으로 남은 행은 `failed`/`interrupted`로 바뀐다.
- 예시 (값은 예시):

```
event: meta
data: {"generationId":"<id>","userMessageId":"<id>","assistantMessageId":"<id>","modelProfileId":"qwen3-8b","context":{"truncated":false,"excludedCount":0,"firstIncludedMessageId":"<id>"}}

id: 0
event: token
data: {"text":"안녕"}

: ping

id: 1
event: token
data: {"text":"하세요."}

id: 2
event: done
data: {"finishReason":"stop","promptTokens":412,"completionTokens":2}
```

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
| 2026-11-30 | **M1 I6a (채팅 스트리밍 백엔드·계약)**: `POST /api/sessions/:id/messages`(202/200, `Idempotency-Key` 필수, 한 트랜잭션 쓰기, 오류 우선순위), `GET /api/generations/:id/stream`(SSE `meta`/`token`/`done`/`error`, `cancelled`·`blocked`는 정의만, `id:` = offset, 하트비트, `Last-Event-ID` 무시) 구현. **breaking change**: `GET /api/sessions/:id/messages`가 최신 50개 + `nextBefore`를 반환하고 `?before=`/`?limit=`이 허용됨 (이전: 전체 경로, 쿼리는 400). 메시지 항목에 `finishReason`/`errorCode` 추가. 에러 코드 `GENERATION_IN_PROGRESS`(409), `CONTEXT_OVERFLOW`(422), `IDEMPOTENCY_KEY_REUSED`(422), `MODEL_NOT_AVAILABLE`(422), `GENERATION_NOT_FOUND`(404), `TOO_MANY_REQUESTS`(429), `SERVICE_UNAVAILABLE`(503) 추가. 마이그레이션 `0004_chat_streaming` ([기능 기록](features/2026-11-30-m1-chat-streaming-api.md)) |
| 2026-11-30 | **M1 I6b (채팅 스트리밍 웹 UI)**: 새 엔드포인트 없음. `GET /api/sessions/:id/messages` 응답의 `finishReason`/`errorCode`(항목)·`nextBefore`(응답)를 **필수(nullable, 기본값 없음)**로 조임 (I6a 코드 리뷰 CR-2). 서버 출력은 변하지 않았다. 웹이 `POST`·`GET /stream`·`?before=`의 첫 소비자가 되었다 ([기능 기록](features/2026-11-30-m1-chat-streaming-web.md)) |
