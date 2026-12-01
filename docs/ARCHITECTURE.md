# 아키텍처

최종 수정: 2026-11-30

> **M1 I6a(2026-11-30)**: 채팅 스트리밍 백엔드(`POST` 전송, SSE 구독, 인메모리 버퍼·러너)가 구현되었다 (아래 "채팅 1턴 흐름"). 웹 UI는 I6b(검증 완료)이며 아래 "웹 채팅 클라이언트"에 있다.
>
> M0(2026-11-29)에서 구현된 부분: 모노레포·패키지 구조, 인프라(compose), DB 스키마·마이그레이션, 설정 로더, api(`GET /api/health`), worker 골격, web 상태 페이지(M1 PR1에서 `/status` 라우트로 이동, 앱 셸·라우터 추가), 포트 인터페이스와 Fake. 그 외(채팅 흐름, GPU 스케줄러, 안전 정책, 이벤트 소비 등)는 **합의된 설계이며 아직 구현되지 않았다**. 각 절에 구현 여부를 표기한다.

## 시스템 구성도

```mermaid
flowchart LR
  Web[web<br/>React + Vite :5173] -->|HTTP / SSE| Api[api<br/>NestJS Fastify :3000]
  Api --> PG[(Postgres 16<br/>pgvector + pg_trgm :15432)]
  Api -->|/api/chat stream, /api/embed| Ollama[Ollama :11434<br/>호스트 Metal GPU]
  Worker[worker<br/>NestJS standalone] --> PG
  Worker -->|OutboxRelay 발행 / consumer| Kafka[(Kafka KRaft :19092)]
  Worker --> Ollama
  Worker -->|spawn, 셸 미사용| Mflux[mflux CLI<br/>tools/image-gen/.venv]
  Worker --> Blob[(data/blobs<br/>sha256 내용 주소)]
  Api --> Blob
  Worker -.선택.-> Rerank[리랭커 사이드카<br/>Python HTTP]
  Kafka --- KUI[kafka-ui :18080]
```

| 구성 요소 | 책임 |
|---|---|
| `apps/web` | React + Vite + TanStack Query UI. 디버그 패널, 모델/리랭커 상태 배지 |
| `apps/api` | HTTP/SSE. 채팅 1턴 처리, ContextBuilder, 인메모리 GenerationBuffer, foreground lease 보유 |
| `apps/worker` | standalone application context. OutboxRelay, Kafka consumer(chunker, summarizer, fact-extractor, purger, character-indexer, image-generator, trace-writer), GPU 스케줄러(P2/P3 pause/resume) |
| Postgres | 메타데이터·메시지·벡터·outbox·트레이스 전부 |
| Kafka | 도메인 이벤트 비동기 처리 (단일 브로커, 힙 512MB). 메모리 부족 시 Redpanda로 대체 가능(코드 변경 없음) |
| Ollama | LLM 채팅/요약/추출, 임베딩 (호스트 실행) |
| mflux CLI | 이미지 생성 서브프로세스 |

상세: [이벤트](design/EVENT_ARCHITECTURE.md), [LLM·Context Builder](design/LLM_AND_MODELS.md), [기억·리랭커](design/MEMORY_SYSTEM.md), [이미지](design/IMAGE_GENERATION.md).

### M0 구현 상태 (as built)

| 구성 요소 | M0에서 구현된 범위 |
|---|---|
| `apps/api` | Fastify 리스너(`API_HOST:API_PORT`, 전역 접두사 `api`, CORS 없음, **Host 허용 목록** `onRequest` 훅: 허용 외 Host는 421, 아래 "Host 허용 목록과 프록시 계층" 참고, 부팅 시 `topics.yaml` 검증), `GET /api/health`, `ZodValidationPipe`, `@ZodResponse` + `ZodResponseInterceptor`, 전역 `ApiExceptionFilter`, nestjs-pino(`authorization`/`cookie` redact). SIGTERM/SIGINT 명시 핸들러로 정상 종료(종료 코드 0). 마이그레이션은 부팅 시 자동 실행하지 않는다 |
| `apps/worker` | `NestFactory.createApplicationContext`. 부팅 시 env·YAML 검증 → Postgres `SELECT 1` → idempotent producer 연결 → 토픽 대조(누락 시 경고, 비치명) → `worker ready` 로그. ref된 30초 하트비트로 프로세스 유지. 시그널 시 하트비트 해제 → producer/admin 해제 → `pool.end()` → 종료 0. 연결 단계별 10초 타임아웃, 실패 시 종료 1. consumer·OutboxRelay 없음 |
| `apps/web` | M0: 단일 페이지 상태 화면, 10초 자동 갱신, 테마 토글(시스템/라이트/다크). M1 PR1: TanStack Router 코드 기반 라우팅(`src/router.ts`의 `createAppRouter`, `src/routes/route-tree.ts`): `/`, `/characters/new`, `/characters/$id`, `/characters/$id/edit`, `/sessions/$id`, `/settings`, `/status`. 알 수 없는 경로와 UUID 형식이 아닌 `$id`는 404(API 호출 없음). 상태 화면은 `/status`로 이동했고 나머지 화면은 정적 플레이스홀더 ([ADR-011](DECISIONS.md)) |
| `packages/*` | `shared`(zod), `core`(포트 18개), `db`(Drizzle), `adapters`(설정·Ollama·Kafka), `testing`(Fake·스텁·컨테이너 헬퍼) |

### 패키지 의존 방향

```mermaid
flowchart LR
  shared --> core --> adapters
  shared --> db
  core --> testing
  shared --> testing
  shared --> web
  adapters --> api
  db --> api
  core --> api
  adapters --> worker
  db --> worker
  core --> worker
```

ESLint `no-restricted-imports`로 강제한다. `shared`·`core`는 `node:*`, `@lcc/db`, `@lcc/adapters` import 금지 (`shared`는 `@lcc/core`도 금지). `web`은 `@lcc/db`/`@lcc/adapters`/`@lcc/core`/`@lcc/testing`/`node:*` 금지.

### 빌드·실행 토폴로지

- 모든 패키지 ESM. 라이브러리와 api/worker는 `module: NodeNext`, 상대 import에 `.js` 확장자. web은 `ESNext` + `Bundler`.
- 패키지별 `tsconfig.build.json`(composite, `src`만, `dist` 출력)과 `tsconfig.json`(noEmit, `src`+`test`+설정 파일, 의존 패키지 build 참조). 루트 `tsconfig.build.json`은 솔루션 파일(web 제외). web은 `tsc -p apps/web/tsconfig.json --noEmit` + Vite 빌드.
- 개발: `make dev` = compose 기동 → `pnpm build` → `concurrently -k`로 `tsc -b -w`, `node --watch apps/api/dist/main.js`, `node --watch apps/worker/dist/main.js`, `vite`. Nest는 tsx/esbuild 없이 tsc 산출물로만 실행한다 (데코레이터 메타데이터 보존).
- 패키지 `exports`는 `dist`의 `index.js`/`index.d.ts`를 가리킨다.

## 설계 원칙

1. 포트/어댑터: LlmProvider, EmbeddingProvider, VectorStore, MessageRepository, CharacterSearch, EventBus/EventConsumer, OutboxRelay, Reranker, SafetyFilter/SafetyClassifier, GenerationBuffer, SettingsStore, Tracer, CurrentUser, BlobStorage, ImageGenerator, Tokenizer.
2. prefix cache 우선: 프롬프트는 잘 안 바뀌는 것을 앞에.
3. 요약되지 않은 턴은 절대 잘라내지 않는다.
4. 채팅 최우선: 백그라운드 작업은 채팅 생성 중 멈춤. 부가기능 장애가 채팅을 막지 않음.
5. 모든 비동기 작업은 재처리 가능 (outbox, 멱등 consumer, retry, DLQ).
6. 관측 가능성: 매 턴 프롬프트·토큰·지연·파생 작업 상태를 UI 디버그 패널에서 확인.

## 요청 및 데이터 흐름

### 채팅 1턴 흐름 (M1 I6a 구현됨, 웹 UI는 I6b 구현됨)

**생성은 `POST`에서 시작한다.** `GET /api/generations/:id/stream`은 이미 시작된 생성의 인메모리 버퍼를 구독만 한다 ([ADR-035](DECISIONS.md)). 이전 문서의 "`GET /stream`에서 생성 시작" 서술은 대체되었다.

```mermaid
sequenceDiagram
  participant C as Client
  participant A as api (ChatService / GenerationRunner)
  participant DB as Postgres
  participant B as 인메모리 GenerationBuffer
  participant O as Ollama
  C->>A: POST /api/sessions/:id/messages (Idempotency-Key)
  A->>DB: 컨텍스트 읽기 (getChatContextSource, RR 읽기 전용)
  A->>A: buildChatContext (순수 함수)
  A->>DB: [send tx] 세션 행 잠금, idempotency_keys, 사용자 메시지(complete), 조수 메시지(streaming), active_leaf_id, last_active_at
  A->>B: open(generationId, meta)
  A-->>C: 202 { generationId, userMessageId, assistantMessageId }
  A->>O: POST /api/chat stream (runner, 자체 AbortController)
  C->>A: GET /api/generations/:id/stream (SSE)
  A->>B: 구독 (offset 0부터 재생 후 실시간)
  B-->>C: meta, token x N
  O-->>A: NDJSON 토큰
  A->>B: append(token)
  A->>DB: [complete tx] 조수 메시지 content/status/tokens/finish_reason
  A->>B: complete(done)
  B-->>C: done (저장 후 전송)
```

M1(I6a)의 실제 단계:

1. `POST` (`Idempotency-Key` 필수). 훅(Host 421, 변경 요청 가드 403/415) → 헤더·본문 검증 → 404 → 멱등 재응답 200 / 키 재사용 422 → 409 `GENERATION_IN_PROGRESS` → 422 `MODEL_NOT_AVAILABLE` → 422 `CONTEXT_OVERFLOW` (전송 거부, 소유자 결정 DQ1 = A) ([API 명세](API.md#post-apisessionsidmessages)).
2. **전송 트랜잭션 (M1)**: `chat_sessions` 행 `FOR NO KEY UPDATE` 잠금 → 멱등 키 조회 → 스트리밍 리프 확인(죽은 `streaming` 행은 `failed`/`interrupted`로 정리) → 리프·모델 재검증 → `idempotency_keys` 선점(`ON CONFLICT DO NOTHING`) → 사용자 메시지 + 조수 메시지(`streaming`, `''`) INSERT → `active_leaf_id`·`last_active_at` UPDATE. 한 트랜잭션이며 실패하면 모두 롤백된다 ([데이터 모델](DATA_MODEL.md#전송-트랜잭션-m1-i6a)).
3. 커밋 뒤 동기적으로 버퍼를 열고(`open`) 러너를 분리 실행한 다음 202를 보낸다. 버퍼가 202 전에 열려 있어 직후의 `GET /stream`이 404가 되지 않는다.
4. 러너: Ollama `/api/chat`(NDJSON 스트림)을 호출한다. 시작 타임아웃(`GENERATION_START_TIMEOUT_MS`, 기본 120초)과 유휴 타임아웃(`GENERATION_IDLE_TIMEOUT_MS`, 기본 60초)을 둔다. 토큰은 버퍼에 쌓고 SSE 구독자에게 중계한다. NUL은 제거한다.
5. **완료 트랜잭션 (M1)**: 조수 메시지 UPDATE(`status`, `content`, `prompt_tokens`, `completion_tokens`, `finish_reason`)를 **먼저** 저장한 뒤 `done`을 보낸다. 실패 시에도 부분 내용과 `error_code`를 먼저 저장한 뒤 `error`를 보낸다.
6. 로그는 생성마다 숫자·ID·열거값만 담은 `generation finished` 한 줄이다 (프롬프트·메시지·캐릭터 텍스트·키 값 금지).

> **M1에서 해당 없는 단계** (설계 문서의 한 트랜잭션 서술에 있던 항목, 각각 이후 마일스톤): **outbox 이벤트**(`chat.message.created`, `llm.call.completed`)는 M3, **foreground lease** 획득·해제는 M4, **Safety.input/output**과 `blocked` 상태는 M7. I6a의 전송·완료 트랜잭션에는 이들이 없다.

- **연결 종료 (I6 임시 규칙)**: 구독자(SSE 연결)가 끊겨도 생성은 **중단하지 않는다**. 러너는 구독자와 독립적으로 완료까지 실행하고 저장한다 (탭을 닫아도 응답은 DB에 남는다). [ADR-023](DECISIONS.md)의 "구독자 0 + 유예 시간 → `AbortController`로 Ollama 중단 + 부분 `cancelled` 저장"과 필수 통합 테스트는 **I7**에서 구현하며, 그때까지 이 문서와 [테스트 전략](TESTING.md)의 해당 서술은 임시 상태다.
- SSE 이벤트: `meta` → `token` × N → `done` | `error` (`cancelled`는 I7, `blocked`는 M7부터 발생하며 스키마만 정의). `id:`는 offset이지만 **`Last-Event-ID` 재개는 I7**이고 I6은 항상 offset 0부터 재생한다.
- **인메모리 버퍼와 러너 구성** (`apps/api/src/chat`): `InMemoryGenerationBuffer`(`GenerationBuffer` 포트 구현, 종료 후 60초 보관, 생성당 구독자 10명 상한), `GenerationRegistry`(살아 있는 생성 목록: D4 판정과 종료 시 일괄 중단), `GenerationRunner`(생성 실행·타임아웃·실패 분류·부팅 스윕), `GenerationStreams`(SSE 응답 작성: 하이재킹, 헤더, 재생, 하트비트, 배압), `ChatService`(전송 오케스트레이션).
- **단일 인스턴스 가정**: 버퍼·레지스트리·부팅 스윕이 프로세스 로컬이다. api를 둘 이상 같은 DB에 띄우면 스트림이 404가 되고 부팅 스윕이 다른 프로세스의 살아 있는 행을 `interrupted`로 바꾼다. 프로덕션 대체는 Redis Streams(`GenerationBuffer` 포트)다.
- **부팅 스윕**: `onApplicationBootstrap`(listen 전)에서 `status='streaming'`인 모든 행을 `failed`/`interrupted`로 바꾼다. DB 오류는 치명적이지 않고(경고 로그 한 줄) 다음 전송 트랜잭션의 정리가 보완한다. 토큰은 메모리에만 있으므로 충돌 시 부분 응답은 사라진다 (M1에서 수용).
- **종료 동작**: `beforeApplicationShutdown`에서 새 전송·구독을 503 `SERVICE_UNAVAILABLE`로 거부하고(`shuttingDown` 플래그), 실행 중인 생성을 `interrupted`로 중단·저장(최대 3초 대기)한 뒤 열린 SSE 응답을 끝내 `app.close()`가 멈추지 않게 한다. 종료 중 503은 내부 오류 로그를 남기지 않는다. 읽지 않고 버티는 SSE 클라이언트가 있어도 5초 안에 종료되는지 통합 테스트가 확인한다.
- SSE는 Fastify 라우팅을 거치므로 Host 허용 목록(421)이 적용된다. 안전한 메서드라 변경 요청 가드는 없고 CORS 헤더도 없다. Vite 프록시는 `X-Accel-Buffering: no`와 압축 없음으로 토큰을 그대로 흘린다 (I6b QA가 개발 서버 경유로 확인: 실제 Ollama에서 중간 상태 2개 이상이 보임).

### 웹 채팅 클라이언트 (M1 I6b)

`apps/web/src/features/sessions/chat`가 위 흐름의 클라이언트 쪽을 구현한다 ([기능 기록](features/2026-11-30-m1-chat-streaming-web.md)). 새 서버 엔드포인트는 없다.

```mermaid
sequenceDiagram
  participant U as 사용자
  participant W as useChatController
  participant A as api
  U->>W: 보내기 (Enter 또는 버튼)
  W->>A: POST /api/sessions/:id/messages (Idempotency-Key)
  A-->>W: 202 또는 200 { generationId, userMessageId, assistantMessageId }
  W->>A: GET /api/generations/:id/stream (fetch, Accept: text/event-stream)
  A-->>W: meta, token x N, done | error
  W->>A: 종료 시 메시지·세션 목록 새로 읽기
```

- **fetch 스트리밍 SSE 파서**: `EventSource` 대신 `fetch` 본문을 `TextDecoder(stream: true)`로 읽는 직접 작성한 파서(`api/sse.ts`)를 쓴다. 요청 헤더와 `AbortSignal`을 제어하고 모든 이벤트를 zod로 검증하기 위해서다. CRLF/LF/CR와 청크 경계를 처리하고, 알 수 없는 이벤트 이름은 건너뛰며, 알려진 이벤트의 잘못된 JSON·스키마 불일치는 `kind: 'schema'` 오류다.
- **새로고침 뒤 붙기(attach)**: 목록의 최신 리프가 `streaming`이고 이 탭에 활성 스트림이 없으면 `generationIdForMessage(leaf.id)`로 스트림에 붙는다. 서버는 항상 offset 0부터 재생하므로 클라이언트는 `meta`마다 텍스트를 `''`로 되돌려 중복을 막는다. 목록을 새로 읽을 때마다 다시 판단한다.
- **멱등 키 규칙**: 보내는 문구마다 키를 하나 만든다 (32자 16진수, `crypto.getRandomValues`). **같은 문구를 네트워크 오류나 5xx(503 포함) 뒤에 다시 보내면 같은 키를 재사용**해 서버의 `200` 재응답(같은 `generationId`, 한 쌍의 행)으로 수렴시킨다. 2xx 성공, 그 밖의 4xx, 문구 변경이면 새 키를 쓴다. 동시에 POST는 하나뿐이다 (ref 가드).
- **포기 정책 (give-up)**: 스트림 유실(404/429/503, 네트워크 끊김, 스키마 오류, 종료 이벤트 없이 끝남)은 조수 메시지 id마다 실패로 센다. 2회 실패하면 붙기를 멈추고 "응답 상태를 확인하지 못했습니다. 페이지를 새로 고쳐 주세요."를 보이며 전송을 다시 허용한다. 서버가 아직 생성 중이면 전송은 409가 되고, 409는 카운터를 리셋해 다시 붙는다.
- **서버 상태와 병합**: 서버 목록이 진실이고 `streaming` 행만 실시간 텍스트·종료 상태로 덮어쓴다. 종료 이벤트 뒤 목록을 다시 읽어 서버의 최종 본문으로 수렴한다. 언마운트나 StrictMode 재마운트는 스트림을 조용히 중단하지만 **서버 생성은 취소하지 않는다** (I6 임시 규칙, 취소는 I7).
- **메시지 목록**: `useInfiniteQuery`(첫 페이지는 쿼리 없는 `GET`, 이후 `?before=<nextBefore>`). 새로 읽기 진행 중에는 "이전 메시지 더 보기"를 막아 진행 중인 더 보기가 조용히 취소되는 경쟁을 피한다.
- 로컬 성능 목표: 캐시 적중 TTFT < 1초, 20~30 tok/s, 기억 검색 < 100ms (리랭커 off).
- Kafka를 거치지 않는 것: 토큰 스트리밍, 기억 검색, 설정 변경 알림, foreground lease.

**계획 (이후 마일스톤, 전체 설계)**: Safety.input → [tx] 유저+AI 메시지 + outbox → foreground lease → ContextBuilder(기억 검색·리랭크) → Ollama → Safety.output(문장 경계) → [tx] AI 메시지 완료 + outbox(`chat.message.created`, `llm.call.completed`) → lease 해제. M1 구현은 이 중 위 "실제 단계"의 부분집합이다.

### 헬스 체크 흐름 (구현됨, M0)

```mermaid
sequenceDiagram
  participant W as web (TanStack Query, 10초)
  participant A as api GET /api/health
  participant P as postgres 프로브
  participant K as kafka 프로브
  participant O as ollama 프로브
  W->>A: GET /api/health (Vite 프록시)
  par 병렬, 각각 HEALTH_TIMEOUT_MS 상한
    A->>P: SELECT 1
    A->>K: admin listTopics (장수명 클라이언트, 지연 연결)
    A->>O: /api/version + /api/tags
  end
  A->>A: 집계 (down / degraded / ok)
  A-->>W: 200 (ok, degraded) 또는 503 (down)
```

- 집계: postgres가 down이면 `down`(503). 아니면 kafka down, ollama down, 기본 chat/embed 모델 미설치 중 하나라도 해당하면 `degraded`. 그 외 `ok`. reranker/imageGenerator는 M0에서 집계에 영향 없음.
- Kafka 프로브는 실패 시 admin 클라이언트를 disconnect(librdkafka 재연결 소음 방지)하고 다음 체크에서 재연결한다. 타임아웃으로 중단된 점검은 `TIMEOUT`으로 분류한다.
- 응답 계약은 [API 명세](API.md).
- Ollama HTTP 클라이언트는 정적 `OllamaModule`(`apps/api/src/infra/ollama.module.ts`, 토큰 `OLLAMA_HTTP_CLIENT`)이 제공하고 `HealthModule`과 `ModelsModule`(`GET /api/models`, 같은 `HEALTH_TIMEOUT_MS`로 제한)이 같은 인스턴스를 쓴다 (M1 I4, [ADR-033](DECISIONS.md)).

### Host 허용 목록과 프록시 계층 (M0 보강)

DNS rebinding 방어. 공격자 도메인이 `127.0.0.1`로 재해석되어도 브라우저는 원래 도메인을 Host로 보내므로, api가 Host를 검사해 거부한다.

```mermaid
flowchart LR
  B[브라우저] -->|Host 127.0.0.1:5173 또는 localhost:5173| V[Vite dev 서버]
  V -->|/api 프록시, changeOrigin false, Host 유지| A[api Fastify onRequest 훅]
  A -->|허용 Host| R[라우트]
  A -->|그 외 Host| X[421 MISDIRECTED_REQUEST]
  B -.->|외부 Host| V2[Vite allowedHosts 기본값: 403]
```

- 구현: `apps/api/src/common/host-allowlist.ts`(훅·로그 정제), `packages/adapters/src/config/env.ts`(`buildAllowedHosts`, `allowedHosts`).
- web dev 서버(`apps/web/vite.config.ts`)는 루트 `.env`/`process.env`에서 `WEB_DEV_PORT`, `API_PORT`, `API_HOST`를 읽어 포트와 프록시 대상을 정한다 ([ADR-020](DECISIONS.md)). `vite preview`(`WEB_PREVIEW_PORT`)는 허용 목록에 없어 `/api`가 421이며 우회하지 않는다.
- 허용: `{127.0.0.1, localhost} × {API_PORT, WEB_DEV_PORT}`, 루프백 `API_HOST`(IPv6는 `[::1]:포트`)와 `API_PORT`의 조합, 포트 80이면 포트 없는 형태. 비교는 소문자. `API_HOST`가 루프백이 아니면 api가 경고 로그를 남기고 그 Host는 허용하지 않는다.
- 로그의 Host는 안전한 문자만 남기고 64자로 제한한다.
- Vite 프록시는 `changeOrigin: false`여야 api가 브라우저의 Host를 본다. `server.allowedHosts`를 `true`로 두면 Vite 쪽 방어가 풀리므로 금지 (정적 테스트가 보호, `packages/testing/test/infra-config.test.ts`).
- SSE/WebSocket도 Fastify 라우팅을 거쳐야 이 훅이 적용된다. **I6a의 `GET /api/generations/:id/stream`은 라우트 핸들러 안에서 `reply.hijack()`하므로 훅은 하이재킹 전에 이미 적용된다** (테스트가 421을 실제 소켓으로 확인).
- 변경 요청(비안전 메서드)에는 CSRF 방어인 변경 요청 가드가 추가로 적용된다 (아래).

### 변경 요청 가드 (M1 I2)

Host 허용 목록 바로 다음에 같은 방식의 `onRequest` 훅으로 등록한다 (`apps/api/src/app.factory.ts`의 `registerHostAllowlist` 다음 `registerMutationGuard`). 훅 순서는 **421(Host) → 403/415(변경 요청 가드) → 라우팅·본문 파싱**이며, 거부 시 `done()`을 호출하지 않아 이후 단계와 라우트가 실행되지 않는다.

```mermaid
flowchart LR
  R[요청] --> H{Host 허용?}
  H -->|아니오| X1[421 MISDIRECTED_REQUEST]
  H -->|예| M{변경 요청 가드}
  M -->|Origin 불일치 / Origin 없고 Sec-Fetch-Site 부적합| X2[403 FORBIDDEN]
  M -->|본문 있고 JSON 아님| X3[415 UNSUPPORTED_MEDIA_TYPE]
  M -->|통과 또는 안전한 메서드| P[라우팅 · 본문 파싱 · 핸들러]
```

- 구현: `apps/api/src/common/mutation-guard.ts`. 판정 함수 `evaluateMutationRequest`는 Fastify 없이 테스트할 수 있는 순수 함수이고, 허용 출처는 `buildAllowedOrigins(allowedHosts)`가 `http://` + 각 항목으로 만든다.
- 모든 경로·모든 비안전 메서드에 적용한다 (경로 접두사 정규화 우회 방지). 판정 규칙은 [API 명세](API.md#변경-요청-가드-m1-i2), 결정 배경은 [ADR-024](DECISIONS.md).

### 캐릭터 저장과 토큰 추정 (M1 I3)

```mermaid
flowchart LR
  W[웹 편집기] -->|POST /api/characters/token-estimate| E[CharactersService]
  E --> T[TokenEstimator: 부팅 시 로컬 토크나이저 로드]
  W -->|POST /api/characters/:id/versions| C[CharactersService]
  C --> R[createCharacterRepository]
  R -->|FOR NO KEY UPDATE 잠금, 버전 INSERT| P[(Postgres)]
  HF[Hugging Face Hub] -.->|make tokenizers 설치 시점만| F[(TOKENIZER_CACHE_DIR)]
  F --> T
```

- 발행: `characters` 행 잠금 → 현재 버전 번호 조회 → 기준 버전과 같으면 `base+1` INSERT, 아니면 409. 이름(`PATCH`)은 버전을 만들지 않는다.
- 추정: 작성자 필드(시스템 프롬프트·설명·성격·시나리오·예시 대화)만 세며(I5 Q6 = B로 영구, 플랫폼·채팅 템플릿은 컨텍스트 빌더가 따로 센다), 파일이 없으면 휴리스틱(`method: heuristic`)으로 대체한다. 동기 CPU 작업이지만 I6a 실측(p95 ≤ 69 ms)으로 워커 스레드는 도입하지 않기로 했다 ([채팅 컨텍스트 조립](#채팅-컨텍스트-조립-m1-i5)).
- 요청 본문은 전역 4 MiB로 제한된다 ([ADR-030](DECISIONS.md)).

### 채팅 컨텍스트 조립 (M1 I5)

채팅 1턴 흐름의 "ContextBuilder" 단계 중 슬롯 ①②④⑥⑦ 조립과 예산 처리가 구현되었다 (③ 요약, ⑤ 기억·로어북은 M3 이후). **I6a의 `ChatService.send`가 `POST` 처리 중 호출한다** (아래 `I6`은 I6a로 구현됨).

```mermaid
flowchart LR
  I6[I6a ChatService.send] -->|getChatContextSource| DB[(packages/db 읽기 전용 RR 트랜잭션)]
  I6 -->|입력 + 토큰 추정기| CB[apps/api/src/chat-context buildChatContext]
  CB -->|Result| I6
  CB -. 타입만 .-> CORE[@lcc/core LlmChatMessage]
  CB -. 매크로 .-> SH[@lcc/shared substituteMacros]
```

- 위치: `apps/api/src/chat-context/` (순수 함수, Nest·I/O·로깅 없음, `@lcc/db`/`@lcc/adapters` 런타임 import 없음 — 정적 import 검사 테스트가 확인). 상세 규칙·상수·템플릿: [LLM·모델](design/LLM_AND_MODELS.md#구현-현황-m1-i5-as-built), [ADR-034](DECISIONS.md).
- 책임 분리: 데이터 수집은 I6(`@lcc/db`의 `getChatContextSource`), 조립은 빌더, 호출은 `LlmProvider`. 빌더는 프롬프트 본문을 로그에 남기지 않고 호출자도 남기지 않는다 (추정치·개수 같은 숫자만 허용).
- 오류: 고정 슬롯이 `num_ctx - 출력 예약`을 넘으면 `Result`의 `context_overflow`. I6a가 422 `CONTEXT_OVERFLOW`로 바꾸며 아무것도 저장하지 않는다.
- **실측 (I6a, AC21)**: 전송 `POST`의 컨텍스트 읽기 + 빌드 p95는 활성 경로 2,000개에서 15~25 ms, 10,000개에서 55~69 ms로 임계값 200 ms보다 훨씬 작아 **워커 스레드와 ① 토큰 수 캐시는 추가하지 않았다** ([기능 기록](features/2026-11-30-m1-chat-streaming-api.md#ac21-측정)).

### 인증/인가

계정 기능 없음. `CurrentUser` 포트가 고정 `local` 사용자를 반환한다. 모든 소유 테이블에 `owner_id`가 있어 멀티유저로 확장 가능하다.

- 구현 (M1 I2): `apps/api/src/infra/current-user.module.ts`의 `CURRENT_USER` 토큰이 `CurrentUser`(`@lcc/core`)를 구현해 `LOCAL_USER_ID`를 반환한다. 서비스는 이 사용자를 owner로 저장소에 명시적으로 넘기고, 저장소의 모든 조회/변경은 `owner_id`로 스코프한다.

### 분기 경로

- `active_leaf_id`에서 재귀 CTE로 `parent_id`를 추적해 활성 경로를 구한다. (M1 I5: 깊이를 세션 메시지 수로 제한하고 메시지마다 첫 방문만 남기는 방식. `CYCLE` 절은 O(n²)여서 대체, [데이터 모델](DATA_MODEL.md#채팅-컨텍스트-읽기-m1-i5)) 결과는 api 메모리 캐시이며 메시지 이벤트로 무효화한다.
- 메시지 수정/재생성 = 형제 노드 생성 + `active_leaf_id` 이동.
- 삭제 전파: soft delete + 이벤트 → Purger가 물리 삭제.

## GPU 스케줄러 (M4 구현 예정)

| 우선순위 | 작업 | 규칙 |
|---|---|---|
| P0 | 채팅 생성 | 항상, foreground lease 보유 |
| P1 | 긴급 요약 | 게이트 없음, 별도 consumer 그룹 |
| P2 | 임베딩 | lease 없고 유휴 5초 이상일 때만 |
| P3 | 일반 요약/사실추출/재색인 | lease 없고 유휴 5초 이상일 때만 |

- lease는 Postgres 행(`gpu_lease`) + NOTIFY. worker는 lease 시 P2/P3 consumer `pause()`, 해제 시 `resume()`.
- lease 모드 2종: `shared`(채팅·임베딩) / `exclusive`(이미지 생성: Ollama 모델 `keep_alive 0`으로 언로드 후 실행).
- 기본 정책은 채팅 우선 (이미지 작업은 대기).

## 안전 정책 (M7 구현 예정)

- 하드 블록 (끌 수 없음): 미성년자 관련 성적 콘텐츠 (입력·출력·이미지 프롬프트).
- 기본 규칙 필터 (키워드/정규식 + 캐릭터 나이 필드), 선택 분류 모델 (SafetyClassifier 포트, 기본 끄기).
- 위기 신호 감지 시 안내 덧붙임.
- 차단 시 `messages.status=blocked` + `llm_calls` 기록.
- Character Card 내용보다 안전 규칙이 우선한다.

## 레이어 구조와 컨벤션

- `packages/core`: 포트(인터페이스 18개, 구현 없음). 런타임 의존은 `@lcc/shared`뿐. 모든 I/O 메서드는 `signal: AbortSignal`을 받고, 예상된 실패는 `Result<T, PortError>`(`kind` 판별 유니온), 데이터는 `readonly`, ID는 브랜드 타입.
- `packages/adapters`: 포트 구현체와 설정 로더. `packages/testing`: Fake 어댑터(`FakeLlmProvider`), `OllamaStub`, 컨테이너 헬퍼.
- `packages/shared`: zod 스키마 단일 원천 (API DTO, SSE, Kafka 이벤트, Character Card).
- DTO 검증은 class-validator 대신 zod + `ZodValidationPipe`.
- **저장소 위치 (M1 I2, [ADR-025](DECISIONS.md))**: Drizzle 기반 저장소는 `@lcc/db`(`packages/db/src/repositories/*`)에 두고 `@lcc/db`에서 export한다 (`createPersonaRepository(db)`). 새 `@lcc/core` 포트를 만들지 않는다 (포트는 18개 유지, 아키텍처 테스트가 검사). 예상된 실패는 `@lcc/shared`의 `Result`(`ok`/`err`)와 `kind` 판별 유니온(`not_found`, `conflict`)으로 돌려주고, api 서비스가 이를 DTO 또는 `ApiHttpException`으로 변환한다. api는 DI 토큰 `PERSONA_REPOSITORY`를 `DB_CLIENT`에서 만든다 (`apps/api/src/personas/*`).
- **동시성**: 기본 페르소나를 켜는 쓰기는 사용자(owner) 행을 `FOR NO KEY UPDATE`로 잠가 직렬화한다 ([데이터 모델](DATA_MODEL.md)). 캐릭터 버전 발행은 `characters` 행을 `FOR NO KEY UPDATE`로 잠가(단일 테이블, 조인 없음) 직렬화하고 버전 번호는 별도 문장으로 읽는다 ([ADR-027](DECISIONS.md)). 삭제된 캐릭터의 대화는 조회 시 조인으로 숨긴다 ([ADR-028](DECISIONS.md)).
- 패키지 의존 방향: api → `@lcc/db`, `@lcc/core`(타입), `@lcc/shared`. web은 `@lcc/shared`만 의존한다.
- 로깅: nestjs-pino (JSON). 민감 헤더 redact. 5xx는 `ApiExceptionFilter`가 `{ errName, pgCode?, constraint?, 스택 프레임 }`만 남기고 예외 메시지·`cause`·요청 본문은 남기지 않는다 (M1 I3). `NODE_ENV=development`이고 `pino-pretty`가 있을 때만 pretty 출력. 트레이스는 `llm_calls`와 `trace_id` (M3).
- HTTP 에러: 모든 에러는 `ApiError { error: { code, message, details? } }`로 변환하며 본문에 스택을 싣지 않는다 ([API 명세](API.md)).
- 설정 에러: env/YAML 검증 실패는 변수·경로 이름만 출력하고 값은 출력하지 않으며 종료 코드 1.
- 종료: api는 SIGTERM/SIGINT 명시 핸들러, worker는 라이프사이클 서비스. 둘 다 정상 종료 시 종료 코드 0 ([ADR-014](DECISIONS.md)).
- DB 클라이언트: `createDbClient(url)` → `{ pool, db, close }`. pool `max 10`, `connectionTimeoutMillis 2000`, `idleTimeoutMillis 30000`, `statement_timeout` 30초, `idle_in_transaction_session_timeout` 60초 (0이면 명시적 `-c ...=0`, `RangeError`로 잘못된 값 거부, migrate CLI는 0/0). 클라이언트별 `'error'` 리스너(에러 객체당 1회 처리)로 Postgres 재시작·유휴 트랜잭션 종료(25P03) 시 프로세스 크래시를 막는다.
- 에러 처리: 예상된 실패는 `Result` 타입, 판별 유니온 + `assertNever`.
- TS 엄격성 규칙: [타입 안정성 정책](design/TYPE_SAFETY.md).
- 임베딩 모델 교체: `embed_model` 컬럼 + 재색인 blue/green.

## 외부 연동 경계

| 서비스 | 호출 방식 | 경계(포트) |
|---|---|---|
| Hugging Face Hub | **설치 시점만**: `make tokenizers`가 고정 호스트의 고정 리비전 URL을 호출 (타임아웃, sha256·크기 검증, 원자적 저장). 런타임 호출 없음. 로컬 파일을 부팅 시 한 번 로드하는 `TokenEstimator` (`@lcc/adapters`) 뒤에 있으며 `TokenCounter` 포트(`@lcc/core`)로 분리된다 ([ADR-029](DECISIONS.md)) | TokenCounter |
| Ollama | HTTP `/api/chat`(**M1 I6a 구현**: `stream: true` NDJSON, 줄마다 zod 검증, `OllamaLlmProvider`, 오류 종류 `connection`/`timeout`/`model_not_installed`(HTTP 404)/`http_status`/`invalid_response`/`stream_error`, [LLM·모델](design/LLM_AND_MODELS.md#ollama-apichat-어댑터-m1-i6a-as-built)), `/api/embed` (M4), `/api/version`, `/api/tags` (M0, zod 검증, 오류 종류 `timeout`/`connection`/`http_status`/`invalid_response`, 태그 정규화 `bge-m3`→`bge-m3:latest`) | LlmProvider, EmbeddingProvider |
| Kafka | `@confluentinc/kafka-javascript` 1.11.0 (`KafkaJS` 호환 API), idempotent producer acks=all. M0: admin(health 프로브, `ensureTopics`), producer 연결 확인만 | EventBus/EventConsumer, OutboxRelay |
| mflux | 인자 배열 spawn (셸 미사용) | ImageGenerator |
| 리랭커 사이드카 | HTTP | Reranker |

모든 외부 응답(Ollama, 사이드카, CLI 결과)은 zod로 런타임 검증한다.

## 프로덕션 대응표

| 로컬 | 프로덕션 |
|---|---|
| Ollama /api/chat | vLLM/SGLang + KV-aware 라우터 |
| Ollama /api/embed | TEI |
| pgvector | Qdrant |
| Postgres messages | ScyllaDB |
| pg_trgm + FTS | OpenSearch |
| 폴링 OutboxRelay | Debezium CDC |
| Kafka 단일 브로커 + JSON/zod | Kafka 클러스터 + Schema Registry |
| 인메모리 GenerationBuffer | Redis Streams |
| app_settings + LISTEN/NOTIFY | 설정 서비스/Redis |
| llm_calls + JSON 로그 | Langfuse + Prometheus/Grafana |
| local 사용자 | 인증 서비스 |
| LocalFsBlobStorage | S3/MinIO + CDN |
| mflux CLI 서브프로세스 | 이미지 생성 서버 (HttpImageGenerator) |

## 배포 구조

배포 없음. 로컬 인프라는 `docker-compose.yml`(프로젝트 `lcc`, 모든 포트 `127.0.0.1` 바인딩 고정(env로 변경 불가), 호스트 포트는 `POSTGRES_HOST_PORT`/`KAFKA_HOST_PORT`/`KAFKA_UI_HOST_PORT`로 변경 가능, 서비스별 `mem_limit`: postgres 512m, kafka 1g, kafka-ui 512m)로 구성한다 (로컬 단독 실행). kafka-ui는 인증 없는 읽기 전용이며 사용 후 `make down`으로 중지한다. 메모리 예산(16GB)은 [로컬 실행 가이드](design/RUNBOOK.md) 참고.
