# 프로젝트 현황

최종 수정: 2026-11-29

## 현재 목표

- **M0·M0 보강·공개 저장소 전환 보강 커밋 완료**. **M1 대화 진행 중**: 소유자가 M1 범위와 동작 결정 D1~D16을 확정했고(권장안 전부 수락, PR마다 확인), 7개 PR로 나눠 진행한다. I1(웹 UI 기반, 이슈 #3 / PR #4)과 I2(변경 요청 가드 + 페르소나, 이슈 #5 / PR #6)는 병합되었고, I3(캐릭터 CRUD)는 검증 완료·PR 게시 대기다. 계획은 아래 "M1 계획".
- 커밋: 공개 저장소에는 전체 이력이 **하나의 초기 커밋**으로 합쳐져 게시되었다. M0 / M0 보강 / 공개 준비 단계 구분은 `docs/features`의 기능 기록에만 남아 있다. 해시는 문서에 적지 않는다.
- 2026-11-29: GitHub 협업 설정(이슈·PR 템플릿, `SECURITY.md`, 브랜치 모델) 완료, 이슈 #1 / PR #2(feature → develop)로 게시, 저장소 설정 적용 완료 ([ADR-021](DECISIONS.md)).
- 기능 기록: [M1 캐릭터 CRUD](features/2026-11-29-m1-character-crud.md), [M1 변경 요청 가드 + 페르소나](features/2026-11-29-m1-mutation-guard-personas.md), [M1 웹 UI 기반](features/2026-11-29-m1-web-ui-foundation.md), [GitHub 협업 설정](features/2026-11-29-github-collaboration-setup.md), [M0 기반](features/2026-11-29-m0-foundation.md), [M0 보강](features/2026-11-29-m0-hardening.md), [공개 저장소 전환 보강](features/2026-11-29-public-release-hardening.md)

> **로컬 DB 리셋 필요**: `0001_init`이 초기 M0 구현 이후 재작성되었으므로 기존 로컬 DB 볼륨은 한 번 초기화해야 한다 (`docker compose down -v` 또는 `docker volume rm lcc_pgdata`, 이후 `make up && make migrate && make seed && make topics`). [RUNBOOK](design/RUNBOOK.md) 참고.

### 마일스톤

| 단계 | 범위 | 완료 기준 | 상태 |
|---|---|---|---|
| M0 기반 | 모노레포, 엄격 TS/ESLint, docker compose(postgres/kafka, kafka-ui는 선택), Drizzle 스키마·마이그레이션, env/설정 zod 검증, models.yaml 로더, api/worker/web 골격, /api/health(Postgres·Kafka·Ollama), Fake 어댑터, Makefile, lefthook, 테마 토글 | typecheck·lint·test 통과, /health 정상, QA 통과 | 완료 (단일 초기 커밋에 포함) |
| M0 보강 | M0 리뷰 지적 사항 반영 (Host 허용 목록, kafka-ui opt-in, DB 인덱스·제약·트리거, pool 타임아웃, drift 검사 등) | 재검증 통과 | 완료 (단일 초기 커밋에 포함) |
| 공개 저장소 전환 보강 | 개인 정보 제거, 포트 env화, 루프백 바인딩 고정, 웹 루트 `.env` 단일 로딩, `.gitignore` 강화 ([ADR-020](DECISIONS.md)) | 테스트·코드 리뷰·보안 리뷰 통과, 히스토리 재작성 | 완료 (단일 초기 커밋에 포함) |
| M1 대화 | 캐릭터·페르소나 CRUD, 세션, Ollama 스트리밍, 취소·재개, 모델 선택. UI 스택 전환 ([ADR-011](DECISIONS.md)) | 끊김·취소 통합 테스트 통과 | 진행 중 (I1·I2 병합됨, I3 검증 완료·PR 게시 대기) |
| M2 분기 | 재생성·수정·분기 전환 UI | 분기 경로 단위 테스트 | 계획 |
| M3 이벤트 | outbox, Kafka, 멱등 consumer, retry/DLQ, TraceWriter, 디버그 패널 | 중복 이벤트·장애 주입 테스트 | 계획 |
| M4 기억 | 청크·임베딩, 계층 요약, 사실 추출, 하이브리드 검색, GPU 스케줄러 | eval 기억 회상 기준선 | 계획 |
| M5 로어북·카드 | 로어북 트리거, Card V2/V3 가져오기/내보내기, 캐릭터 검색 | E2E 통과 | 계획 |
| M5.5 아바타 | BlobStorage, 업로드, mflux CLI 생성, 후보 선택, GC | 생성·저장·제공 통합 테스트 | 계획 |
| M6 리랭커 | 토글, onnx/http, 폴백, on/off eval | 리랭커 장애 시에도 채팅 정상 | 계획 |
| M7 마감 | 안전 필터, 삭제 전파 검증, 백업, 문서화 | 전체 테스트 + eval 리포트 | 계획 |

### M1 계획 (7개 PR)

동작 결정은 [REQUIREMENTS](REQUIREMENTS.md#m1-동작-결정) (D1~D16). PR마다 소유자 확인 후 진행한다. 순서: I1 → I2 → I3 → I4 (I5는 I4와 병렬 가능) → I6 → I7.

| PR | 범위 | 상태 |
|---|---|---|
| I1 web-ui-foundation | Tailwind v4, shadcn 방식 컴포넌트, TanStack Router, 앱 셸, 홈, 플레이스홀더, 404, 상태 페이지 전환, `CLAUDE.md` 병합 규칙 ([기록](features/2026-11-29-m1-web-ui-foundation.md)) | 완료 (병합됨, 이슈 #3 / PR #4) |
| I2 mutation-guard-personas | 변경 요청 가드(CSRF 등, [ADR-024](DECISIONS.md)), 페르소나 CRUD(soft delete, 마이그레이션 `0003`, [ADR-025](DECISIONS.md), [ADR-026](DECISIONS.md)), `/settings` 페르소나 UI. `Idempotency-Key` 테이블은 I6으로 이동 ([기록](features/2026-11-29-m1-mutation-guard-personas.md)) | 완료 (병합됨, 이슈 #5 / PR #6) |
| I3 character-crud | 캐릭터 CRUD, 불변 버전 발행(409), 서버 토큰 추정(`@huggingface/tokenizers`), 편집기·상세·삭제·홈 그리드, 본문 한도 4 MiB, 마이그레이션 없음 ([ADR-027](DECISIONS.md)~[ADR-030](DECISIONS.md), [기록](features/2026-11-29-m1-character-crud.md)) | 검증 완료, PR 게시 대기 |
| I4 sessions-models | 세션, 모델 선택 | 계획 |
| I5 context-builder | 컨텍스트 빌더, 초과 시 오래된 턴 제외 ([ADR-022](DECISIONS.md)) (I4와 병렬 가능) | 계획 |
| I6 chat-streaming | Ollama 스트리밍 채팅, SSE, `Idempotency-Key` 저장 테이블(전방 마이그레이션, I2에서 이동) | 계획 |
| I7 generation-cancel-resume | 취소·재개, 연결 끊김 유예 ([ADR-023](DECISIONS.md)) | 계획 |

### 문서 모순 (분석에서 발견, 이후 PR에서 해소)

| 내용 | 해소 시점 |
|---|---|
| SSE에 `cancelled` 종료 이벤트가 없다 (D1/D2의 `cancelled` 저장 상태와 불일치) | I6/I7 |
| ARCHITECTURE의 한 트랜잭션 서술에 outbox/Safety/lease가 포함되어 있으나 각각 M3/M7/M4 범위다 (M1에서는 해당 없음을 명시해야 함) | I6 |
| 시퀀스 다이어그램은 `GET /stream`에서 생성을 시작하지만 본문은 `POST`에서 시작한다고 서술 | I6 |
| 메시지 서브트리 삭제가 M1 태그지만 M1에는 호출하는 곳이 없다 (M2 분기/삭제로 이동 검토) | I3~I6에서 결정 |
| 스키마 주석이 카드 가져오기를 "M3"으로 적었으나 실제로는 M5 | 해소됨 (I2): `packages/db/src/schema/characters.ts`의 주석을 M5로 수정 |
| `characters.name`은 버전이 없는 필드인데 `{{char}}`가 불변 프롬프트에 쓰인다 (이름 변경 시 과거 프롬프트 재현 불가) | 해소됨 (I3): 소유자 결정 Q1a로 이름 변경은 기존 세션의 이후 턴에 적용되는 동작을 수용한다 ([D7](REQUIREMENTS.md#m1-동작-결정), [ADR-027](DECISIONS.md)) |
| API.md의 `PATCH /api/characters/:id` "초안 수정"은 초안 스키마가 없는 것과 모순 | 해소됨 (I3): `PATCH`는 이름만, 내용은 `POST .../versions`. API.md 갱신 완료 ([API 명세](API.md#캐릭터-m1-i3)) |

## 최근 완료

- 2026-11-29: **M1 PR3(I3, 캐릭터 CRUD) 검증 완료, PR 게시 대기**. vitest 88 파일 / 2339 테스트, db-drift·web build 통과, 브라우저 QA 회귀 Ready for acceptance, 코드 리뷰 `No blocking findings`, 보안 리뷰 `No security blockers`, DB 리뷰 `No DB blockers`. 잠금 모드 테스트 보강 완료. 상세 [M1 캐릭터 CRUD](features/2026-11-29-m1-character-crud.md).
- 2026-11-29: **M1 PR1(I1)·PR2(I2) 병합** (I1 이슈 #3 / PR #4, I2 이슈 #5 / PR #6).
- 2026-11-29: M1 PR2(I2, 변경 요청 가드 + 페르소나) 검증 완료 (이후 병합). vitest 71 파일 / 1617 테스트, typecheck·lint·db-drift·web build 통과, 코드 리뷰 `No blocking findings`, 보안 리뷰 `No security blockers` (3회차 재검토). 브라우저 QA 회귀 확인 통과(Ready for acceptance). 상세 [M1 변경 요청 가드 + 페르소나](features/2026-11-29-m1-mutation-guard-personas.md).
- 2026-11-29: M1 PR1(웹 UI 기반) 구현·검증 완료 (이후 병합) (QA `QA passed`, 코드 리뷰 `No blocking findings`, 보안 리뷰 `No security blockers`). 상세 [M1 웹 UI 기반](features/2026-11-29-m1-web-ui-foundation.md).
- 2026-11-29: **GitHub 협업 설정 완료** (`make test` 58 파일 / 1141 테스트 통과, 코드 리뷰 `No blocking findings`, 보안 리뷰 `No security blockers`). 상세 [GitHub 협업 설정](features/2026-11-29-github-collaboration-setup.md).
- 2026-11-29: **M0 보강 구현·검증·커밋 완료** (typecheck·lint·db-drift 통과, `make test` 56 파일 / 1006 테스트 통과, 코드/보안/DB 리뷰 차단 항목 없음). 상세 [M0 보강](features/2026-11-29-m0-hardening.md).
- 2026-11-29: **M0 기반 완료**, 커밋됨 (lefthook pre-commit의 typecheck·lint 통과). 상세 [M0 기반](features/2026-11-29-m0-foundation.md).
- 2026-11-29: UI 스택(§22)과 테마(§23) 설계 확정 ([ADR-011](DECISIONS.md), [ADR-012](DECISIONS.md)).
- 2026-11-29: 전체 설계 확정 (사용자와 합의) 및 초기 `docs/` 문서 세트 작성.
- 2026-11-29: mflux + FLUX.2 Klein 4B 4bit 로컬 벤치마크 실측 ([ADR-007](DECISIONS.md)).

## 다음 할 일

1. **I3** 마무리: 이슈·PR 게시를 소유자에게 요청 (게시는 명시적 요청 시에만). 로컬에서는 `make tokenizers`(또는 `make setup`)로 토크나이저 파일을 받고, I2 이후 `make migrate`가 적용되어 있어야 한다 ([로컬 실행 가이드](design/RUNBOOK.md)).
2. **I4** 착수 (세션, 모델 선택). I2·I3 후속 항목은 아래 "I2 후속 작업", "I3 후속 작업" 참고.

## 블로커

없음.

## 알려진 이슈

태그는 처리 예정 마일스톤이다. M0 리뷰의 `M0 보강` 항목은 모두 해소되었다 ([M0 보강](features/2026-11-29-m0-hardening.md)).

### 후속 작업 (M0 보강 리뷰에서 도출)

| 태그 | 내용 |
|---|---|
| M1 | ~~CSRF 방어~~ **해소됨 (I2, 2026-11-29)**: 변경 요청 가드 구현 ([ADR-024](DECISIONS.md), [API 명세](API.md#변경-요청-가드-m1-i2)) |
| M1 | 메시지 서브트리 삭제는 단일 재귀 `DELETE`로 하고 `active_leaf_id`를 먼저 옮긴다 (깊은 cascade 재귀 위험) |
| M1 | SSE/WebSocket은 Fastify 라우팅을 거쳐야 Host 허용 목록 훅이 적용된다 |
| M1 | `Idempotency-Key` 저장 테이블은 설계 §11에 없어 전방 마이그레이션으로 추가. **I6로 이동** (I2에서는 도입하지 않음) |
| LOW | `DATABASE_URL`의 쿼리 파라미터(`options`, `statement_timeout`, `idle_in_transaction_session_timeout`)가 풀 설정을 덮어씀: env 검증에서 거부하거나 문서화 |
| LOW | `client.int.test.ts`의 ALTER ROLE을 `IN DATABASE lcc_test`로 한정 |
| M2 | outbox/`processed_events` 보존(retention) 정책, TraceWriter의 23503은 재시도 대신 폐기 |
| M4 | 세션별 정확 KNN 또는 `hnsw.iterative_scan`, `embed_model`로 필터, 한국어 trigram은 클러스터 ctype `en_US.utf8`에 의존 |
| 참고 | `vite preview`(`WEB_PREVIEW_PORT`)에서는 `/api`가 지원되지 않는다 (421). api 허용 목록에 preview 포트가 없는 것이 의도다 ([ADR-020](DECISIONS.md)) |

### I2 후속 작업 (I2 리뷰·QA에서 도출)

| 태그 | 내용 |
|---|---|
| I4 | 세션 생성 트랜잭션에서 페르소나를 `SELECT ... FOR SHARE`(`deleted_at IS NULL`)로 잠가 연결한다. `FOR KEY SHARE`는 soft delete의 `UPDATE`와 충돌하지 않아 부족하다. 세션 생성 대 페르소나 삭제 경쟁 테스트도 추가 ([ADR-026](DECISIONS.md)) |
| LOW | ~~예외 필터 DB 에러 로그 정리~~ **해소됨 (I3, 2026-11-29)**: 5xx 로그는 `internalErrorLog`가 `{ errName, pgCode?, constraint?, 스택 프레임 }`만 남기고 메시지·`cause`는 남기지 않는다 ([기능 기록](features/2026-11-29-m1-character-crud.md)) |
| LOW | pino-http 요청 직렬화기는 `host`만 정제한다. `origin`/`sec-fetch-site` 헤더는 원문이 요청 로그에 남으므로 `sanitizeHeaderForLog` 적용을 검토한다 (가드의 거부 로그는 이미 정제함) |
| I4 | 삭제 대화상자의 "대화 N개" 문구(N>0)는 대화를 만들 수 없어 브라우저로 확인하지 못했다. 세션 생성이 가능해지면 QA에서 확인한다 |
| M7 | soft delete된 페르소나의 물리 삭제는 Purger가 담당한다 ([데이터 모델](DATA_MODEL.md)) |
| 참고 | D6: 페르소나를 수정하면 그 페르소나를 쓰는 세션의 이후 턴에 영향이 있다 (고정은 참조 기준, 불변 버전이 아님). [REQUIREMENTS](REQUIREMENTS.md#m1-동작-결정) |

### I3 후속 작업 (I3 리뷰·QA에서 도출)

| 태그 | 내용 |
|---|---|
| I4 | 세션 목록·개수 쿼리마다 `characters.deleted_at IS NULL` 조인을 포함한다 ([ADR-028](DECISIONS.md)). 세션 생성 트랜잭션에서 캐릭터를 단일 테이블 `SELECT ... FOR SHARE`(조인 없음, `deleted_at IS NULL`)로 잠그고 **잠금 아래에서 `current_version_id`를 읽어** 고정한다. 생성 대 삭제·발행 경쟁 테스트도 추가 |
| I5/I6 | 토큰 추정은 동기 CPU(최악 약 0.1~0.17초)다. 스트리밍과 같은 프로세스에서 돌 때 워커 스레드로 옮기는 것을 검토한다 |
| 이후 expand 마이그레이션 | 복합 FK로 `characters.current_version_id`와 `chat_sessions.character_version_id`가 같은 캐릭터의 버전임을 보장 (현재는 앱이 보장) |
| LOW | 버전은 상한 없이 누적된다. 변경 없는 발행을 단축하는 처리는 선택 사항 |
| M5 | 캐릭터 목록 페이지네이션은 `?q=` 검색과 함께 |
| LOW | 페르소나 스키마는 NUL만 거부하고 단독 서러게이트는 거부하지 않는다 (캐릭터 스키마는 둘 다 거부) |
| LOW (선택) | 5xx 로그 필터의 정규식 길이 상한과 `pgCode` 형식 검사로 추가 강화 |
| ~~LOW~~ | ~~통합 테스트의 풀 정리가 실패 시에도 실행되도록 보강~~ **해소됨 (I3)**: `releaseClient`로 `ROLLBACK` 후 반환 |
| 확인 | 삭제 대화상자의 "대화 N개"(N>0) 문구는 대화를 만들 수 없어 브라우저로 확인하지 못했다. 세션 생성이 가능해지면(I4) QA에서 확인 |
| 확인 | 375px 폭은 1회차에 iframe으로 확인했고 2회차 회귀에서는 500px까지만 부분 확인했다 |
| 참고 | web 번들이 500 kB 청크 경고를 낸다 (빌드는 통과). 코드 분할 검토 |
| 참고 | `.vitest/` 리포트 디렉터리는 로컬 절대 경로를 담으므로 gitignore했다 (`/.vitest/`) |

### 기타

- 설치된 Ollama 모델 중 `x/flux2-klein:4b`는 Ollama v0.32.6 이후 이미지 생성 제거로 사용 불가 ([ADR-007](DECISIONS.md)).
- 테스트용 Kafka 이미지(`confluentinc/cp-kafka:8.4.1`)가 compose(`apache/kafka:4.4.0`)와 다르다 ([ADR-013](DECISIONS.md)).
- `KafkaProbe` 재연결 경로(실패 후 admin 재생성, 해제 실패)는 `apps/api/test/kafka.probe.test.ts`가 다룬다.

## 최근 검증 결과

| 날짜 | 명령 | 결과 |
|---|---|---|
| 2026-11-29 | `make typecheck` (M0 보강 후) | 통과 |
| 2026-11-29 | `make lint` (`--max-warnings 0`, M0 보강 후) | 통과 |
| 2026-11-29 | `make db-drift` | 통과 (스키마와 마이그레이션 일치) |
| 2026-11-29 | `make test` (M0 보강 후) | 56 파일 / 1006 테스트 통과 (M0 시점 49 / 712). lockfile 변경 없음 |
| 2026-11-29 | 공개 저장소 전환 보강: `make test` 첫 실행 | 첫 실행 57 파일 / 1076 테스트, 수정 후 58 파일 / 1102 테스트 통과. 코드 리뷰 1라운드 `Changes required`(HIGH 수정됨) → 2라운드 `No blocking findings`, 보안 `No security blockers` ([기록](features/2026-11-29-public-release-hardening.md)) |
| 2026-11-29 | GitHub 협업 설정: `make test` | 58 파일 / 1141 테스트 통과 (`infra-config.test.ts` 85/85). 코드 리뷰 1라운드 `Changes required` → 2라운드 `No blocking findings`, 보안 리뷰 `No security blockers` (2라운드) |
| 2026-11-29 | M1 PR1: `make typecheck` / `make lint` / `pnpm --filter @lcc/web run build` | 통과 |
| 2026-11-29 | M1 PR1: `make test` | 64 파일 / 1229 테스트 통과 (LOW 반영 후 재실행도 통과, typecheck·lint·web build 통과) |
| 2026-11-29 | M1 PR1: 브라우저 QA / 코드 리뷰 / 보안 리뷰 | `QA passed` / `No blocking findings` (LOW 4건 반영) / `No security blockers` ([기록](features/2026-11-29-m1-web-ui-foundation.md)) |
| 2026-11-29 | 브라우저 QA | M0 보강에서는 재실행 안 함 (UI 변경 없음). 프록시는 curl·api 로그로 확인: api가 Host `127.0.0.1:5173`/`localhost:5173`을 봄, 외부 Host는 Vite 403 / api 421 |
| 2026-11-29 | code-reviewer / security-reviewer / db-reviewer (M0 보강, 2라운드) | `No blocking findings` / `No security blockers` (최종 0건) / `No DB blockers` |
| 2026-11-29 | M0 기반: `make test` 49 파일 / 712 테스트, 브라우저 QA 1차 `Not ready` → 수정 후 `QA passed` | 통과 (커밋됨) |
| 2026-11-29 | mflux 0.24.0 `mflux-generate-flux2 --model flux2-klein-4b --quantize 4` 768×768 4단계 (참고/검증 환경: M1 Pro) | 33~37초, 품질 양호 (상세는 [이미지 생성](design/IMAGE_GENERATION.md)) |
| 2026-11-29 | M1 I2 1회차: `make test` | 71 파일 / 1587 테스트 통과, typecheck·lint·`make db-drift`·web build 통과. 브라우저 QA 기능 통과, 결함 D1(MEDIUM)·D2(LOW)·D3(LOW) 발견 |
| 2026-11-29 | M1 I2 2회차: `make test` / 리뷰 | 71 / 1598 통과. QA 재확인 D1~D3 통과(Ready for acceptance). 코드 `No blocking findings`(LOW 1), 보안 `No security blockers`(LOW 1), DB `No DB blockers`(LOW 1) |
| 2026-11-29 | M1 I2 3회차: vitest / typecheck / lint / `make db-drift` / web build | 71 파일 / 1617 테스트, 나머지 모두 통과. 코드 재검토 `No blocking findings`, 보안 재검토 `No security blockers`. 브라우저 QA 회귀 확인 통과 ([기록](features/2026-11-29-m1-mutation-guard-personas.md)) |
| 2026-11-29 | M1 I3 1회차: `make test` / 토크나이저 일치 / QA / 리뷰 | 88 파일 / 2303 테스트 통과, db-drift·web build 통과. Python `tokenizers`와 13/13 일치. 브라우저 QA 21/22 (D1 MEDIUM: 다크 오류 문구 대비 3.07:1). 코드 `No blocking findings`, 보안 `No security blockers`, DB `No DB blockers` |
| 2026-11-29 | M1 I3 2회차: `make test` / 리뷰 / QA | 88 / 2337 통과, db-drift·web build 통과. QA 회귀 Ready for acceptance (axe 위반 0, 대비 라이트 7.65:1 이상 / 다크 8.37:1 이상). 코드 재검토 `No blocking findings`(LOW: 잠금 모드 테스트 연결, 보강 중), 보안 재검토 `No security blockers`, DB 재검토 `No DB blockers` ([기록](features/2026-11-29-m1-character-crud.md)) |

## 미해결 질문

- `mflux-save`로 4bit 모델을 미리 저장했을 때의 로딩 최대 메모리·디스크 절감 효과 (후속 실측).

## 확정 메모

- **outbox**: 발행 완료 행은 7일 후 정리. `published_at is null` 부분 인덱스.
- **멱등 consumer**: `processed_events(consumer, event_id)`를 결과 저장과 같은 트랜잭션에 기록.
- `character_assets`: 대표 아바타(`is_primary`)는 캐릭터당 1개를 부분 유니크 인덱스로 보장.
- `rerank_mode`: `inherit`/`on`/`off` (기본 `inherit`).
- 벡터 차원은 `bge-m3` dense 1024.
- DB jsonb 컬럼은 읽을 때 zod 검증한다.
- `character_versions` 불변성 가드는 DB 트리거로 결정 ([ADR-018](DECISIONS.md)).
