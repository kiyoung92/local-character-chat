# M1 PR6a: 채팅 스트리밍 백엔드·계약

최종 수정: 2026-11-30

## 개요

상태: 완료 (병합됨, 이슈 #13 / PR #14)

M1 대화 마일스톤의 7개 PR 중 여섯 번째(I6)를 **두 PR로 나눈 앞부분(I6a)**이다 (소유자 결정 D-SPLIT). 브랜치 `feature/m1-chat-streaming-api`, 이슈 #13 / PR #14로 병합되었다. I6a는 채팅 스트리밍의 **백엔드와 공유 계약**을 구현한다: 메시지 전송 `POST`(생성 시작, 멱등성), SSE 구독 `GET`, Ollama `/api/chat` 어댑터, 인메모리 버퍼·러너, 마이그레이션 `0004`, 메시지 목록 페이지네이션. 웹 UI(입력창, 스트리밍 표시, 오류·제외 안내, 이전 메시지 더 보기)는 **I6b**이며 [별도 기록](2026-11-30-m1-chat-streaming-web.md)에 있다 (검증 완료·PR 게시 대기).

관련 결정: [ADR-035](../DECISIONS.md)(생성 수명주기), [ADR-036](../DECISIONS.md)(멱등 키와 오류 우선순위), [ADR-037](../DECISIONS.md)(특수 토큰), [ADR-033](../DECISIONS.md)(미설치 모델 동작 해소), [ADR-023](../DECISIONS.md)(연결 끊김, I7), [ADR-034](../DECISIONS.md). 계약은 [API 명세](../API.md#post-apisessionsidmessages), 흐름은 [아키텍처](../ARCHITECTURE.md#채팅-1턴-흐름-m1-i6a-구현됨-웹-ui는-i6b), 스키마는 [데이터 모델](../DATA_MODEL.md#채팅-스트리밍-스키마-m1-i6a), 어댑터는 [LLM·모델](../design/LLM_AND_MODELS.md#ollama-apichat-어댑터-m1-i6a-as-built), 테스트는 [테스트 전략](../TESTING.md#m1-i6a에서-추가된-테스트-2026-11-30).

## 요구사항

### 소유자 결정 (2026-11-30, 모두 권장안)

- **D-SPLIT**: 두 PR. I6a = 백엔드 + 계약 (보안·DB 리뷰 필요, QA 불필요), I6b = 웹 (QA 필요).
- **DQ1 = A**: `context_overflow`이면 전송을 거부한다. 422 `CONTEXT_OVERFLOW`, 아무것도 저장하지 않고 LLM을 호출하지 않으며 입력한 텍스트는 유지, 한국어 오류.
- **DQ2 = A**: 세션 모델이 `installed: false`로 알려지면 "보내기" 비활성화 + 안내(`ollama pull`), Ollama가 꺼져 있거나 모르면 전송 허용 (UI는 I6b). 서버는 설치 여부를 검사하지 않고 생성 중 HTTP 404를 `model_not_installed`로 처리한다.
- **DQ3 = A**: 최신 50개, "이전 메시지 더 보기"로 50개씩 (API는 I6a, UI는 I6b).
- **DQ4 = A**: 데스크톱 Enter 전송·Shift+Enter 줄바꿈(IME 조합 중에는 전송 안 함), 터치 기기는 Enter 줄바꿈 (I6b).
- **DQ5 = A**: D13 문구를 새 응답 근처에 `role="status"`로, 그 응답에만 (I6b). 서버는 SSE `meta`로 전달 (I6a).
- 분석가 기본값 수락: 메시지 ≤ 10,000자 + NUL·단독 서러게이트 거부, 실패 행에 부분 텍스트 유지, 스트리밍 중 입력창은 편집 가능(전송만 차단), I6은 연결이 끊겨도 중단하지 않음(I7이 유예 추가), `finishReason: length`는 완료로 저장.

### 범위 (I6a)

- 공유 계약 (`packages/shared`): 전송 요청·응답, `Idempotency-Key` 스키마, SSE 이벤트 판별 유니온(`meta`/`token`/`done`/`error` + 정의만 `cancelled`/`blocked`), 메시지 목록 쿼리·응답, 새 에러 코드.
- DB: 마이그레이션 `0004_chat_streaming`, 채팅 저장소(전송 트랜잭션, 완료·실패 저장, 부팅 스윕), 활성 경로 페이지네이션.
- 어댑터: `LlmProvider.chat` Ollama `/api/chat` 스트림, 환경 변수 3개.
- api: 전송·스트림 엔드포인트, 러너·버퍼·레지스트리, 숫자만 담는 로그, 부팅 스윕, 종료 처리.

### 범위 밖

- I6b: 웹 UI 전부 (AC22~AC36).
- I7: `POST /api/generations/:id/cancel`, `cancelled` 발생·부분 저장, `Last-Event-ID` 재개, 구독자 계수, 유예 환경 변수, AbortController 중단과 필수 통합 테스트, ADR-023과 ARCHITECTURE/TESTING 정렬.
- M2 재시도·재생성·수정·분기·서브트리 삭제, M3 outbox·`llm_calls`·TraceWriter·프롬프트 스냅샷, M4 GPU lease·요약, M7 Safety·`blocked` 발생.
- 마크다운 렌더링, 전역 동시성 제한, 특수 토큰 재작성 (ADR-037), 컨텍스트 읽기의 경로 상한(M2/M4), 워커 스레드·① 캐시 (측정으로 불필요).

### 인수 기준 (AC1~AC21, 요약)

AC1 전송 한 트랜잭션·롤백, AC2 키 검증, AC3 멱등 재응답·20개 동시, AC4 키 재사용 422, AC5 본문 검증·원문 저장, AC6 세션 가시성 404, AC7 생성 중 409·동시 두 키, AC8 리프 재검증, AC9 기록 계약 종단 간, AC10 컨텍스트 초과 422, AC11 `meta` 먼저, AC12 토큰 순서·offset·저장 후 `done`, AC13 실패 경로, AC14 스트림 계약(헤더·재생·404/400/421/429·하트비트·`Last-Event-ID` 무시), AC15 연결 종료가 중단하지 않음, AC16 부팅 스윕·영구 409 없음, AC17 숫자만 로그, AC18 페이지네이션(10,000개), AC19 마이그레이션, AC20 변경 가드·구조화 메시지, AC21 컨텍스트 빌드 시간 측정. 웹 AC22~AC36은 I6b.

## 구현 계획

- 보안 리뷰: 필요 / DB 리뷰: 필요 / QA: I6a 불필요 (웹 변경 없음, I6b에서 필요).
- 소유: `backend-developer`(shared·core·adapters·db·api), `test-engineer`(테스트와 `packages/testing`), `documentation-manager`(문서).
- 핵심 설계: 생성은 `POST`에서 시작하고 `generationId` = 조수 메시지 UUIDv7, 구독은 인메모리 버퍼를 읽기만 한다. 전송 트랜잭션은 세션 행 잠금 아래에서 멱등 키·리프·모델을 재검증하고 두 메시지와 키 행을 한 번에 쓴다. 완료·실패는 저장이 SSE 종료 이벤트보다 먼저다. 새 의존성 없음 (SSE는 `reply.raw` 위에 직접 작성, NDJSON 파서·SHA-256은 `node:crypto`). 자세한 내용은 [ADR-035](../DECISIONS.md), [ADR-036](../DECISIONS.md).
- 계획 대비 변경 (기록):
  - 환경 변수 `GENERATION_FIRST_TOKEN_TIMEOUT_MS` → `GENERATION_START_TIMEOUT_MS`: 공개 저장소 안전 테스트(`infra-config.test.ts`)가 `_TOKEN_`을 포함한 `.env.example` 키를 자격 증명으로 간주한다. 휴리스틱을 완화하지 않고 이름을 바꾸기로 결정했다.
  - START/IDLE 상한 600000 → 300000 (undici 300초 기본 제한, 코드 리뷰 CR-3).
  - 새 에러 코드 `SERVICE_UNAVAILABLE`(503) 추가 (종료 구간, CR-4).
  - `generation-streams.ts`, `chat.tokens.ts`, `common/request-log.ts` 파일 추가 (SSE 작성 분리, 순환 import 방지, 요청 로그의 `Idempotency-Key` 가림).
  - 공유 스키마 응답 필드를 웹 기존 테스트 호환을 위해 `.nullable().default(null)`로 두었다 (I6b에서 조임).

## 구현 내역

변경 범위 (경로는 저장소 루트 기준):

**공유 (`packages/shared`)**: `src/chat.ts`(신규: 전송 요청·응답, `IdempotencyKeySchema`, `generationIdForMessage`, `FINISH_REASONS`, `GENERATION_ERROR_CODES`, `generationErrorMessage`, SSE 이벤트 스키마·판별 유니온), `src/api-error.ts`(에러 코드 7개), `src/sessions.ts`(`?before`/`?limit` 쿼리, `nextBefore`, 메시지 항목에 `finishReason`/`errorCode`), `src/index.ts`.

**코어 (`packages/core`)**: `ports/llm-provider.ts`(`LlmUsage.promptTokens`가 `number | null`, `promptCachedTokens`, `LlmChatFailure`), `ports/generation-buffer.ts`(`finishReason`). 포트는 18개 그대로.

**어댑터 (`packages/adapters`)**: `ollama/ollama-http-client.ts`(`chatStream`, `FetchLikeInit`), `ollama/ollama-chat.ts`(요청 본문·NDJSON 스키마·파서), `ollama/llm-chat-error.ts`, `ollama/ollama-llm-provider.ts`(신규), `config/env.ts`(환경 변수 3개), `index.ts`. `.env.example`.

**DB (`packages/db`)**: `src/schema/chat.ts`(`messages.error_code`와 CHECK 4개, `messages_streaming_idx`, `idempotencyKeys`), `migrations/0004_chat_streaming.sql`과 `meta/`(drizzle 생성, 직접 수정 없음), `src/repositories/chat.ts`(신규: `findIdempotency`, `sendMessage`, `completeGeneration`, `failGeneration`, `failOrphanedGenerations`), `src/repositories/sessions.ts`(`listActivePath` 페이지네이션, `locateOnActivePath`, `selectPathPage`, `ChatContextSourceRecord.activeLeafId`, 미리보기 `nullif`), `src/index.ts`.

**api (`apps/api`)**: `src/chat/*`(신규: `chat.module.ts`, `chat.tokens.ts`, `chat.controller.ts`, `chat.service.ts`, `generation-runner.ts`, `generation-registry.ts`, `in-memory-generation-buffer.ts`, `generation-streams.ts`, `sse.ts`, `llm-request.ts`, `generation-log.ts`), `src/infra/llm.module.ts`, `src/sessions/session-repository.module.ts`, `sessions.module.ts`/`sessions.controller.ts`/`sessions.service.ts`(페이지 쿼리 전달, `before_not_on_path` 400), `src/common/request-log.ts`와 `app.module.ts`(`Idempotency-Key` 헤더 값 가림), `src/common/api-exception.filter.ts`(503 → `SERVICE_UNAVAILABLE`, 종료 중 503은 오류 로그 생략).

**테스트·도구**: [테스트 전략](../TESTING.md#m1-i6a에서-추가된-테스트-2026-11-30). `packages/testing`의 `FakeLlmProvider`(`gate`, `holdAfterTokens`, `promptCachedTokens`), `OllamaStub`(`/api/chat` NDJSON 모드).

### API·데이터 변경

- API: `POST /api/sessions/:id/messages`, `GET /api/generations/:id/stream` 신규. **breaking**: `GET /api/sessions/:id/messages`가 최신 50개 + `nextBefore`를 반환 (이전: 전체 경로)하고 `?before`/`?limit` 허용 (이전: 400). 새 에러 코드 `GENERATION_IN_PROGRESS`, `CONTEXT_OVERFLOW`, `IDEMPOTENCY_KEY_REUSED`, `MODEL_NOT_AVAILABLE`, `GENERATION_NOT_FOUND`, `TOO_MANY_REQUESTS`, `SERVICE_UNAVAILABLE`. 상세는 [API 명세](../API.md).
- 데이터: 마이그레이션 `0004_chat_streaming` (expand 전용, 새 테이블 `idempotency_keys`, `messages.error_code`, CHECK 4개, `messages_streaming_idx`). `make db-drift` 통과. 상세와 수동 롤백 메모는 [데이터 모델](../DATA_MODEL.md#채팅-스트리밍-스키마-m1-i6a).
- 환경 변수: `GENERATION_START_TIMEOUT_MS`(120000), `GENERATION_IDLE_TIMEOUT_MS`(60000), `SSE_HEARTBEAT_INTERVAL_MS`(15000). 새 의존성 없음.

### 알려진 동작 메모·한계

- 토큰은 메모리에만 있다: 충돌·재시작 시 부분 응답이 사라지고 행은 `failed`/`interrupted`가 된다 (부팅 스윕).
- **단일 api 인스턴스 가정** (버퍼·레지스트리·스윕이 프로세스 로컬).
- I6은 연결이 끊겨도 생성을 중단하지 않는다 (임시, I7에서 ADR-023 구현). `Last-Event-ID` 무시.
- 400끼리(헤더·본문·`:id`·쿼리)의 보고 순서는 계약이 아니다 (Nest가 파라미터 파이프를 병렬 실행, 실제로는 `:id`가 먼저).
- 리터럴 특수 토큰은 재작성하지 않는다 (ADR-037, M5 hard gate). `idempotency_keys`는 TTL이 없다.
- ~~`prompt_eval_count`가 캐시된 토큰을 포함하는지 미검증.~~ **해소됨 (I6b QA, 2026-11-30)**: 포함한다. 실제 Ollama에서 `prompt_eval_count` ÷ 추정치 비율은 0.88~0.99였다 (추정치가 실제보다 1~12% 많음) ([I6b 기록](2026-11-30-m1-chat-streaming-web.md#qa-수치-실제-ollama-개발-서버-프록시-경유)). `thinking` 필드는 버린다.
- ~~공유 응답 스키마의 `.nullable().default(null)`은 I6b에서 `.nullable()`로 조여야 한다.~~ **해소됨 (I6b, 2026-11-30)**: 세 필드 모두 `.nullable()`.

## 검증 이력

### 1회차

| 항목 | 결과 |
|---|---|
| `pnpm build` / `pnpm typecheck` / `pnpm lint` / `make db-drift` | 통과 (`FakeLlmProvider`의 `promptCachedTokens` 보완 뒤) |
| `pnpm test:unit` | 96 파일 / 2724 테스트 통과 (38 s) |
| `make test` | **122 파일 / 3458 테스트 통과**, 실패·건너뜀 없음, 286 s (기준 105 / 2983 대비 +17 파일, +475 테스트). 실제 토크나이저 패리티 테스트 실행됨 |
| 결정성 재실행 (2회) | 신규·변경된 `chat.http`, `generation-streams`, `generation-runner`, `in-memory-generation-buffer`, `chat.int`, `chat-ollama-stub.int`, `chat-repository.int` 모두 통과 (각 235 테스트) |
| test-engineer | `Sufficient automated evidence` (AC1~AC21). 프로덕션 결함 없음 |
| QA | 불필요 (UI 변경 없음, 웹 테스트는 새 응답 모양에서도 그대로 통과) |
| 코드 리뷰 | `No blocking findings`. LOW: **CR-1** 검증 순서 주석 오류(Nest가 파라미터 파이프를 역순·병렬 실행, `:id`가 먼저 보고됨), **CR-2** 공유 응답 스키마 `.nullable().default(null)` (I6b 필수 후속), **CR-3** START/IDLE 상한 600000이 undici 300초 제한보다 커 적용되지 않음, **CR-4** 종료 구간에서 POST가 커밋되어 러너가 중단되지 않거나 SSE가 닫히지 않아 `app.close()`가 10초까지 지연될 수 있음, **CR-5** 테스트의 `expect.any(String) as unknown` |
| 보안 리뷰 | `No security blockers`. LOW **SEC-1**: 제공자 출력의 NUL이 완료·실패 저장을 모두 실패시켜 행이 `streaming`으로 남음. 특수 토큰: I6 수용·문서화, M5 hard gate. 비차단 메모: Origin 위조(위협 모델 밖), 전역 스트림 상한 없음, 읽지 않는 SSE 클라이언트의 종료 테스트 권장, 완료·실패 UPDATE가 소유자가 아닌 세션·메시지 id로 필터(서버 내부 호출자만) |
| DB 리뷰 | `No DB blockers`. LOW **DB-1** `messages.finish_reason` CHECK 없음, **DB-2** 기존 데이터에 `0004` 적용 테스트 없음, **DB-3** `idempotency_keys` 무한 증가(후속). 메모: 전송 트랜잭션에 데드락 사이클 없음, `ON CONFLICT` 재조회 정확, 21만 건에서 `0004` 약 0.23초(ACCESS EXCLUSIVE), `before` 확인 O(distance) 10,000개에서 최악 38 ms |

소유자(메인 세션) 결정으로 LOW 지적을 모두 1회차에 수정하기로 했다 (수정 1회). DB-3과 CR-2는 후속 기록만 한다.

수정 내용 (backend-developer): CR-1 주석 두 곳을 "400끼리의 순서는 계약이 아님"으로 정정. CR-3 START/IDLE 상한을 `300_000`으로 낮추고 Korean 주석·`.env.example` 문구 추가. CR-4 `SERVICE_UNAVAILABLE`(503) 코드와 `shuttingDown` 플래그 도입 (`GenerationRegistry.beginShutdown`, 종료 후 시작된 러너는 즉시 중단, `ChatService.send`와 `GenerationStreams.serve`는 503, `GenerationStreams` 생성자에 `registry` 인자 추가). SEC-1 러너가 토큰의 NUL을 **제거**(`stripNul`)해 스트림 텍스트와 DB 내용을 일치시키고, `failGeneration`이 예외를 내면 내용 `''`로 한 번 더 시도(`persistFailure`). DB-1 `messages_finish_reason_check`와 `messages_finish_reason_status_check` 추가 후 `0004`를 삭제·재생성 (직접 수정 없음).

### 2회차 (수정 반영)

| 항목 | 결과 |
|---|---|
| `pnpm build` / `pnpm typecheck` / `pnpm lint` / `make db-drift` | 통과 |
| `make test` | **123 파일 / 3494 테스트 통과**, 실패·건너뜀 없음, 286 s (1회차 122 / 3458 대비 +1 파일, +36 테스트, 2회차 LOW 수정 포함 최종) |
| test-engineer | `Sufficient automated evidence`, 프로덕션 결함 없음 |
| 추가·변경 테스트 | `migrations-upgrade.int.test.ts`(4, DB-2: 0003 상태 DB에 `complete`/`failed`/`streaming` 행을 넣고 `0004` 적용, 행 불변·CHECK 6개 `convalidated`·부팅 스윕), `constraints.int`(+3, `finish_reason` CHECK), `migrations.int`(+1), `migration-files`(+1), `generation-registry`(+6, 종료 플래그), `generation-runner`(+7, 종료 뒤 러너 중단·NUL·`failGeneration` 재시도), `generation-streams`(+2, 종료 중 503), `chat.http`(+5, 종료 중 503·CR-5 수정), `chat.int`(+4, 종료 구간·**읽지 않는 raw 소켓 SSE 클라이언트가 있어도 `app.close()`가 5초 안에 끝남**·NUL 종단 간·`failGeneration` 재시도), `chat-ollama-stub.int`(+1, NUL 토큰), `http-errors`(+1, 503 매핑), env 상한 300000 테스트 갱신 |
| 코드 재검토 | `No blocking findings`. LOW 2건을 메인 세션이 수정: (1) 종료 중 503이 내부 오류로 로깅됨 → 예외 필터가 `SERVICE_UNAVAILABLE`은 오류 로그를 건너뜀 + `apps/api/test/api-exception-log.test.ts` 테스트, (2) `sessions.ts`의 낡은 `finish_reason` 주석 정정 |
| 보안 재검토 | `No security blockers` |
| DB 재검토 | `No DB blockers` |
| QA | 불필요 (UI 변경 없음) |
| 수정 횟수 | 1 / 5 |


### AC21 측정

전송 `POST`의 컨텍스트 읽기 + 빌드(`getChatContextSource` + `buildChatContext`) 시간. 3회 워밍업 뒤 25회 측정, 같은 로컬 환경 (`apps/api/test/integration/chat-context-timing.int.test.ts`). 판정 기준은 p95 ≤ 200 ms이며 넘으면 워커 스레드·① 카운트 캐시를 소유자에게 보고하기로 했다.

| 추정기 | 활성 경로 크기 | p95 (로그 값, 반올림) | p95 (직접, 읽기+빌드) | 읽기 p95 | 빌드 p95 | 중앙값 | 최댓값 |
|---|---|---|---|---|---|---|---|
| 휴리스틱 (토크나이저 캐시 없음) | 2,000 | 15 ms | 16.6 ms | 16.3 ms | 0.4 ms | 11.1 ms | 18.3 ms |
| 휴리스틱 | 10,000 | 55 ms | 55.4 ms | 54.5 ms | 1.0 ms | 50.2 ms | 57.5 ms |
| Qwen/Qwen3-8B 토크나이저 (캐시 있음) | 2,000 | 25 ms | 23.8 ms | 14.7 ms | 10.3 ms | 21.0 ms | 36.1 ms |
| Qwen/Qwen3-8B 토크나이저 | 10,000 | 69 ms | 64.3 ms | 54.2 ms | 10.6 ms | 58.0 ms | 66.1 ms |

가장 큰 p95는 69 ms로 임계값 200 ms보다 훨씬 작다. 단일 값 최댓값은 118 ms(토크나이저, 10,000개, 로그 값)였다. 포함된 기록은 전송당 248~287개(휴리스틱), 302~339개(토크나이저)다. **결론: 워커 스레드와 ① 토큰 수 캐시는 추가하지 않는다.** 시간은 대부분 읽기이며 빌드는 최대 약 10 ms다. 테스트는 5초 상한만 단언하고 200 ms를 넘으면 경고만 한다.

## 커밋

브랜치 `feature/m1-chat-streaming-api`. 이슈 #13 / PR #14로 병합되었다. 해시는 문서에 적지 않는다.

## 후속 작업

전체 목록과 태그는 [프로젝트 현황의 I6a 후속 작업](../PROJECT_STATUS.md#i6a-후속-작업)에 있다. 요약:

- ~~**I6b (필수)**: 공유 스키마 조이기, 웹 UI 전부~~ **I6b 기록으로 이동·해소**: [M1 채팅 스트리밍 웹 UI](2026-11-30-m1-chat-streaming-web.md).
- I7: 연결 끊김 유예·`cancelled`·`Last-Event-ID` 재개·필수 통합 테스트, 필요 시 `messages_finish_reason_status_check` 완화.
- M5 hard gate: 리터럴 특수 토큰 무력화 ([ADR-037](../DECISIONS.md)).
- 후속: `idempotency_keys` TTL(+ `created_at` 인덱스), `before` 확인 쿼리 O(distance)의 100,000개 초과 재검토, 읽지 않는 SSE 클라이언트 종료 의존성(소켓 닫힘), 전역 스트림 상한 없음, 다중 인스턴스 버퍼(Redis Streams), thinking 모델, ~~`prompt_eval_count` 캐시 포함 여부~~(해소: 포함), M2 메시지 삭제 시 `idempotency_keys` id.
- 소유자: 병합 뒤 로컬에서 api를 멈추고 `make migrate`가 필요하다 (`0004`).
