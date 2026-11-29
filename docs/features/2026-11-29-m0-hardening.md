# M0 보강

최종 수정: 2026-11-29

## 개요

상태: 완료 (커밋됨)

M0 구현 위에, M0 기반 리뷰에서 나온 개선 사항([M0 기반 후속 작업](2026-11-29-m0-foundation.md))을 모두 반영한 보강 작업. 신규 기능은 없고 보안·DB·코드 견고성·검증 강화만 포함한다. UI 변경이 없어 브라우저 QA는 재실행하지 않았다.

## 요구사항

- 범위: M0 리뷰의 `M0 보강` 태그 항목(보안 LOW 3건, DB MEDIUM 2건·LOW 1묶음, 코드 LOW 묶음)을 해소한다.
- 비범위: M1 이후 항목(CSRF, 메시지 서브트리 삭제 등)은 후속 작업으로 기록만 한다.
- 인수 기준: `make typecheck`, `make lint`, `make db-drift`, `make test` 통과, 코드/보안/DB 리뷰 차단 항목 없음.

## 구현 계획

- 보안 리뷰: 필요 / DB 리뷰: 필요 / QA: 불필요 (UI 변경 없음, 프록시는 curl과 api 로그로 확인)

## 구현 내역

### 보안

- **Host 허용 목록** (`apps/api/src/common/host-allowlist.ts`): Fastify `onRequest` 훅이 Host가 허용 목록에 없으면 421 `MISDIRECTED_REQUEST`(`ApiError` 신규 코드, `packages/shared/src/api-error.ts`)로 거부한다. 허용 값은 `{127.0.0.1, localhost} × {API_PORT, WEB_DEV_PORT}`, 루프백 `API_HOST`(IPv6는 대괄호)와 `API_PORT`의 조합, 포트가 80이면 포트 없는 형태 추가 (`buildAllowedHosts`, `packages/adapters/src/config/env.ts`). 비교는 소문자. 로그의 Host는 안전한 문자만 남기고 64자로 제한(`sanitizeHostForLog`, `sanitizeRequestLog`). `API_HOST`가 루프백이 아니면 api가 경고 로그를 남기고 그 Host는 421.
- 신규 env `WEB_DEV_PORT` (기본 5173, `.env.example`, `env.ts`). 이 시점에는 Vite의 포트가 5173으로 하드코딩되어 있어 값이 같아야 했다. (대체됨 2026-11-29: 이후 vite가 `WEB_DEV_PORT`를 직접 읽도록 바뀌어 이 제약은 사라졌다. [공개 저장소 전환 보강](2026-11-29-public-release-hardening.md), [ADR-020](../DECISIONS.md))
- **Vite 프록시** (`apps/web/vite.config.ts`): `/api`를 `{ target: 'http://127.0.0.1:3000', changeOrigin: false }`로 프록시해 api가 브라우저의 원래 Host(`127.0.0.1:5173`/`localhost:5173`)를 본다. `server.allowedHosts`는 절대 `true`로 두지 않는다 (정적 테스트가 보호).
- **kafka-ui opt-in**: compose 프로필 `tools`, `restart: "no"`. `make up`/`make dev`는 띄우지 않고 `make kafka-ui`로만 기동. `make down`은 `--profile tools`를 사용해 함께 중지.
- **make 변수 보간 방지**: Makefile에 `override PROMPT := $(value PROMPT)`와 `export PROMPT`. image-test는 `--prompt=<값>` 단일 argv로 전달.

### DB

- **`0001_init` 재생성** (아래 "리셋 필요" 참고): FK 지원 인덱스 `chat_sessions_{character_version_id,persona_id,active_leaf_id,summary_watermark_id}_idx`, `character_assets_character_kind_idx`, `character_imports_original_blob_id_idx`, `memory_chunks_session_id_idx`(부분 인덱스 유지), `memory_facts_session_id_idx`(기존 부분 인덱스 대체), `memory_facts_superseded_by_idx`, `characters_current_version_id_idx`. `messages_session_id_id_uq` UNIQUE(`session_id`,`id`) + 복합 FK `messages_session_parent_fk (session_id, parent_id) → messages(session_id, id) ON DELETE CASCADE`(부모는 같은 세션만). `blob_variants_distinct_check`(자기 참조 방지).
- **`0002_character_versions_guard`** (커스텀): `BEFORE UPDATE OR DELETE` 트리거. UPDATE와 단독 DELETE는 SQLSTATE `23000`으로 거부, 캐릭터/사용자 cascade에 의한 삭제는 허용. `SET search_path = pg_catalog, public`, `public.` 한정, SECURITY INVOKER.
- **Pool** (`packages/db/src/client.ts`): 클라이언트별 `'error'` 리스너(유휴 트랜잭션 종료 25P03 등으로 프로세스가 죽는 것 방지, 에러 객체별 중복 제거). 기본 `statement_timeout` 30초, `idle_in_transaction_session_timeout` 60초. 0이면 `options`로 명시적 `-c ...=0`을 보낸다(migrate CLI는 0/0). 잘못된 값은 `RangeError`.
- **`make db-drift`**: 임시 복사본에서 `drizzle-kit check`와 `generate </dev/null`을 실행하고 차이가 있으면 실패.
- **리셋 필요**: `0001`이 초기 M0 구현 이후 재작성되었으므로 기존 로컬 DB 볼륨은 한 번 초기화해야 한다 (`docker compose down -v` 또는 `docker volume rm lcc_pgdata`). [RUNBOOK](../design/RUNBOOK.md) 참고.

### 코드

- worker: start 중 종료 신호가 오면 start를 중단하고 종료 코드 0 (`worker failed to start` 로그 없음).
- api: 부팅 시 `topics.yaml` 검증.
- `ensureTopics`: `createTopics`가 false를 반환하면 재분류.
- `.gitignore`: `/data/`로 루트 고정.
- db CLI: `.env` 읽기 오류 메시지 정제.
- `check-prereqs`: Ollama 서버 실행 여부 확인.

## 검증 이력

### 1회차 (최종)

| 항목 | 결과 |
|---|---|
| `make typecheck` | 통과 |
| `make lint` | 통과 |
| `make db-drift` | 통과 |
| `make test` | 56 파일 / 1006 테스트 통과 (M0는 49 / 712). lockfile 변경 없음 |
| 브라우저 QA | 재실행 안 함 (UI 변경 없음). 프록시는 curl과 api 로그로 확인: api가 Host `127.0.0.1:5173`/`localhost:5173`을 봄, 외부 Host는 Vite가 403, api 직접은 421 |
| 코드 리뷰 | `No blocking findings` (2라운드) |
| 보안 리뷰 | `No security blockers` (최종 라운드 지적 0건) |
| DB 리뷰 | `No DB blockers` |

## 커밋

작업 당시 커밋 메시지는 "M0 보강: 리뷰 지적 사항 반영 ..."이었다. 공개 저장소에는 전체 이력이 **하나의 초기 커밋**으로 합쳐져 게시되었다. M0 / M0 보강 / 공개 준비 단계 구분은 `docs/features`의 기능 기록에만 남아 있다. 해시는 적지 않는다.

## 후속 작업

[프로젝트 현황](../PROJECT_STATUS.md)의 "알려진 이슈"와 동일하다.

- (M1) CSRF 방어: 안전하지 않은 메서드는 `Origin`이 허용된 origin이거나 `Sec-Fetch-Site`가 same-origin/none일 때만 허용, `Content-Type: application/json` 요구. 첫 변경 엔드포인트와 함께 추가.
- (M1) 메시지 서브트리 삭제는 단일 재귀 `DELETE`로 하고 `active_leaf_id`를 먼저 옮긴다 (깊은 cascade 재귀 위험).
- (M1) SSE/WebSocket은 반드시 Fastify 라우팅을 거쳐 Host 훅이 적용되게 한다.
- (LOW) `DATABASE_URL` 쿼리 파라미터(`options`, `statement_timeout`, `idle_in_transaction_session_timeout`)가 풀 설정을 덮어쓴다: env 검증에서 거부하거나 문서화.
- (LOW) `client.int.test.ts`의 ALTER ROLE을 `IN DATABASE lcc_test`로 한정.
- (M2) outbox/`processed_events` 보존 정책, TraceWriter의 23503은 재시도 대신 폐기.
- (M4) 세션별 정확 KNN 또는 `hnsw.iterative_scan`, `embed_model` 필터, 한국어 trigram은 클러스터 ctype `en_US.utf8`에 의존.
- (대체됨 2026-11-29) `WEB_DEV_PORT`는 vite에 하드코딩된 5173과 일치해야 한다 → vite가 루트 `.env`의 `WEB_DEV_PORT`를 읽도록 변경됨 ([공개 저장소 전환 보강](2026-11-29-public-release-hardening.md)).
