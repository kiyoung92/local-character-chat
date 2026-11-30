# 아키텍처

최종 수정: 2026-11-30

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

### 채팅 1턴 흐름 (M1 이후 구현 예정)

```mermaid
sequenceDiagram
  participant C as Client
  participant A as api
  participant DB as Postgres
  participant O as Ollama
  C->>A: POST /api/sessions/:id/messages (Idempotency-Key)
  A->>A: Safety.input
  A->>DB: [tx] 유저 메시지 + AI 메시지(streaming) + outbox
  A-->>C: { generationId }
  C->>A: GET /api/generations/:id/stream (SSE)
  A->>A: foreground lease 획득
  A->>A: ContextBuilder (활성 경로, 기억 검색, 리랭크, 조립, 예산 검증)
  A->>O: /api/chat stream (AbortController)
  O-->>A: 토큰
  A-->>C: GenerationBuffer -> SSE (meta, token x N, done|blocked|error)
  A->>A: Safety.output (문장 경계)
  A->>DB: [tx] AI 메시지 완료 + outbox(chat.message.created, llm.call.completed)
  A->>A: lease 해제
```

1. POST (Idempotency-Key 필수, 중복이면 기존 generationId 반환)
2. Safety.input
3. [tx] 유저 메시지 + AI 메시지(streaming) + outbox
4. generationId 반환, 클라이언트가 `/stream` 연결
5. foreground lease 획득
6. ContextBuilder (활성 경로, 기억 검색, 리랭크, 조립, 예산 검증)
7. Ollama `/api/chat` stream + AbortController
8. 토큰 → GenerationBuffer → SSE (끊겨도 생성 계속, offset 재개, cancel 시 부분 저장)
9. Safety.output (문장 경계)
10. [tx] AI 메시지 완료 + outbox(`chat.message.created`, `llm.call.completed`)
11. lease 해제

- 클라이언트 연결 종료 시 AbortController로 Ollama 스트림까지 끊는 것은 **통합 테스트 필수 항목**.
- SSE 이벤트: `meta` → `token` × N → `done` | `blocked` | `error`. `Last-Event-ID`로 재개.
- 로컬 성능 목표: 캐시 적중 TTFT < 1초, 20~30 tok/s, 기억 검색 < 100ms (리랭커 off).
- Kafka를 거치지 않는 것: 토큰 스트리밍, 기억 검색, 설정 변경 알림, foreground lease.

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
- SSE/WebSocket(M1 이후)도 Fastify 라우팅을 거쳐야 이 훅이 적용된다.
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
- 추정: 작성자 필드(시스템 프롬프트·설명·성격·시나리오·예시 대화)만 세며(I5 Q6 = B로 영구, 플랫폼·채팅 템플릿은 컨텍스트 빌더가 따로 센다), 파일이 없으면 휴리스틱(`method: heuristic`)으로 대체한다. 동기 CPU 작업이므로 스트리밍과 같은 프로세스에서는 워커 스레드를 검토한다 (I6에서 실측과 함께 결정, [프로젝트 현황](PROJECT_STATUS.md#i5-후속-작업-i5-리뷰에서-도출)).
- 요청 본문은 전역 4 MiB로 제한된다 ([ADR-030](DECISIONS.md)).

### 채팅 컨텍스트 조립 (M1 I5)

채팅 1턴 흐름의 "ContextBuilder" 단계 중 슬롯 ①②④⑥⑦ 조립과 예산 처리가 구현되었다 (③ 요약, ⑤ 기억·로어북은 M3 이후). 스트리밍 호출(I6) 전까지는 호출하는 곳이 없다.

```mermaid
flowchart LR
  I6[I6 채팅 서비스 예정] -->|getChatContextSource| DB[(packages/db 읽기 전용 RR 트랜잭션)]
  I6 -->|입력 + 토큰 추정기| CB[apps/api/src/chat-context buildChatContext]
  CB -->|Result| I6
  CB -. 타입만 .-> CORE[@lcc/core LlmChatMessage]
  CB -. 매크로 .-> SH[@lcc/shared substituteMacros]
```

- 위치: `apps/api/src/chat-context/` (순수 함수, Nest·I/O·로깅 없음, `@lcc/db`/`@lcc/adapters` 런타임 import 없음 — 정적 import 검사 테스트가 확인). 상세 규칙·상수·템플릿: [LLM·모델](design/LLM_AND_MODELS.md#구현-현황-m1-i5-as-built), [ADR-034](DECISIONS.md).
- 책임 분리: 데이터 수집은 I6(`@lcc/db`의 `getChatContextSource`), 조립은 빌더, 호출은 `LlmProvider`. 빌더는 프롬프트 본문을 로그에 남기지 않고 호출자도 남기지 않는다 (추정치·개수 같은 숫자만 허용).
- 오류: 고정 슬롯이 `num_ctx - 출력 예약`을 넘으면 `Result`의 `context_overflow`. I6이 사용자용 오류로 바꾼다.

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
| Ollama | HTTP `/api/chat`, `/api/embed` (M1), `/api/version`, `/api/tags` (M0, zod 검증, 오류 종류 `timeout`/`connection`/`http_status`/`invalid_response`, 태그 정규화 `bge-m3`→`bge-m3:latest`) | LlmProvider, EmbeddingProvider |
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
