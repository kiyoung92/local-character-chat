# 프로젝트 현황

최종 수정: 2026-11-29

## 현재 목표

- **M0·M0 보강·공개 저장소 전환 보강 커밋 완료**. 다음은 **M1 대화** 착수.
- 커밋: 공개 저장소에는 전체 이력이 **하나의 초기 커밋**으로 합쳐져 게시되었다. M0 / M0 보강 / 공개 준비 단계 구분은 `docs/features`의 기능 기록에만 남아 있다. 해시는 문서에 적지 않는다.
- 2026-11-29: GitHub 협업 설정(이슈·PR 템플릿, `SECURITY.md`, 브랜치 모델) 완료, 브랜치 `feature/github-templates`에서 미커밋 ([ADR-021](DECISIONS.md)).
- 기능 기록: [GitHub 협업 설정](features/2026-11-29-github-collaboration-setup.md), [M0 기반](features/2026-11-29-m0-foundation.md), [M0 보강](features/2026-11-29-m0-hardening.md), [공개 저장소 전환 보강](features/2026-11-29-public-release-hardening.md)

> **로컬 DB 리셋 필요**: `0001_init`이 초기 M0 구현 이후 재작성되었으므로 기존 로컬 DB 볼륨은 한 번 초기화해야 한다 (`docker compose down -v` 또는 `docker volume rm lcc_pgdata`, 이후 `make up && make migrate && make seed && make topics`). [RUNBOOK](design/RUNBOOK.md) 참고.

### 마일스톤

| 단계 | 범위 | 완료 기준 | 상태 |
|---|---|---|---|
| M0 기반 | 모노레포, 엄격 TS/ESLint, docker compose(postgres/kafka, kafka-ui는 선택), Drizzle 스키마·마이그레이션, env/설정 zod 검증, models.yaml 로더, api/worker/web 골격, /api/health(Postgres·Kafka·Ollama), Fake 어댑터, Makefile, lefthook, 테마 토글 | typecheck·lint·test 통과, /health 정상, QA 통과 | 완료 (단일 초기 커밋에 포함) |
| M0 보강 | M0 리뷰 지적 사항 반영 (Host 허용 목록, kafka-ui opt-in, DB 인덱스·제약·트리거, pool 타임아웃, drift 검사 등) | 재검증 통과 | 완료 (단일 초기 커밋에 포함) |
| 공개 저장소 전환 보강 | 개인 정보 제거, 포트 env화, 루프백 바인딩 고정, 웹 루트 `.env` 단일 로딩, `.gitignore` 강화 ([ADR-020](DECISIONS.md)) | 테스트·코드 리뷰·보안 리뷰 통과, 히스토리 재작성 | 완료 (단일 초기 커밋에 포함) |
| M1 대화 | 캐릭터·페르소나 CRUD, 세션, Ollama 스트리밍, 취소·재개, 모델 선택. UI 스택 전환 ([ADR-011](DECISIONS.md)) | 끊김·취소 통합 테스트 통과 | 계획 (다음) |
| M2 분기 | 재생성·수정·분기 전환 UI | 분기 경로 단위 테스트 | 계획 |
| M3 이벤트 | outbox, Kafka, 멱등 consumer, retry/DLQ, TraceWriter, 디버그 패널 | 중복 이벤트·장애 주입 테스트 | 계획 |
| M4 기억 | 청크·임베딩, 계층 요약, 사실 추출, 하이브리드 검색, GPU 스케줄러 | eval 기억 회상 기준선 | 계획 |
| M5 로어북·카드 | 로어북 트리거, Card V2/V3 가져오기/내보내기, 캐릭터 검색 | E2E 통과 | 계획 |
| M5.5 아바타 | BlobStorage, 업로드, mflux CLI 생성, 후보 선택, GC | 생성·저장·제공 통합 테스트 | 계획 |
| M6 리랭커 | 토글, onnx/http, 폴백, on/off eval | 리랭커 장애 시에도 채팅 정상 | 계획 |
| M7 마감 | 안전 필터, 삭제 전파 검증, 백업, 문서화 | 전체 테스트 + eval 리포트 | 계획 |

## 최근 완료

- 2026-11-29: **GitHub 협업 설정 완료** (`make test` 58 파일 / 1141 테스트 통과, 코드 리뷰 `No blocking findings`, 보안 리뷰 `No security blockers`). 상세 [GitHub 협업 설정](features/2026-11-29-github-collaboration-setup.md).
- 2026-11-29: **M0 보강 구현·검증·커밋 완료** (typecheck·lint·db-drift 통과, `make test` 56 파일 / 1006 테스트 통과, 코드/보안/DB 리뷰 차단 항목 없음). 상세 [M0 보강](features/2026-11-29-m0-hardening.md).
- 2026-11-29: **M0 기반 완료**, 커밋됨 (lefthook pre-commit의 typecheck·lint 통과). 상세 [M0 기반](features/2026-11-29-m0-foundation.md).
- 2026-11-29: UI 스택(§22)과 테마(§23) 설계 확정 ([ADR-011](DECISIONS.md), [ADR-012](DECISIONS.md)).
- 2026-11-29: 전체 설계 확정 (사용자와 합의) 및 초기 `docs/` 문서 세트 작성.
- 2026-11-29: mflux + FLUX.2 Klein 4B 4bit 로컬 벤치마크 실측 ([ADR-007](DECISIONS.md)).

## 다음 할 일

0. **소유자**: 저장소 생성 후 GitHub 설정 수행 (기본 브랜치 `develop`, squash 기본 메시지, 브랜치별 병합 방식 rulesets, Private vulnerability reporting, 브랜치 보호). 체크리스트는 `CLAUDE.md`와 [기록](features/2026-11-29-github-collaboration-setup.md).
1. **M1 대화** 착수: 요구 분석/계획 → Tailwind v4 + shadcn/ui + TanStack Router 도입, `Idempotency-Key` 저장용 테이블(전방 마이그레이션) 추가, 아래 M1 후속 항목 처리.

## 블로커

없음. (소유자 GitHub 설정은 저장소 생성 후 수행 예정이며 M1 착수를 막지 않는다.)

## 알려진 이슈

태그는 처리 예정 마일스톤이다. M0 리뷰의 `M0 보강` 항목은 모두 해소되었다 ([M0 보강](features/2026-11-29-m0-hardening.md)).

### 후속 작업 (M0 보강 리뷰에서 도출)

| 태그 | 내용 |
|---|---|
| M1 | CSRF 방어: 안전하지 않은 메서드는 `Origin`이 허용된 origin이거나 `Sec-Fetch-Site`가 same-origin/none일 때만 허용하고 `Content-Type: application/json`을 요구. 첫 변경 엔드포인트와 함께 추가 |
| M1 | 메시지 서브트리 삭제는 단일 재귀 `DELETE`로 하고 `active_leaf_id`를 먼저 옮긴다 (깊은 cascade 재귀 위험) |
| M1 | SSE/WebSocket은 Fastify 라우팅을 거쳐야 Host 허용 목록 훅이 적용된다 |
| M1 | `Idempotency-Key` 저장 테이블은 설계 §11에 없어 전방 마이그레이션으로 추가 |
| LOW | `DATABASE_URL`의 쿼리 파라미터(`options`, `statement_timeout`, `idle_in_transaction_session_timeout`)가 풀 설정을 덮어씀: env 검증에서 거부하거나 문서화 |
| LOW | `client.int.test.ts`의 ALTER ROLE을 `IN DATABASE lcc_test`로 한정 |
| M2 | outbox/`processed_events` 보존(retention) 정책, TraceWriter의 23503은 재시도 대신 폐기 |
| M4 | 세션별 정확 KNN 또는 `hnsw.iterative_scan`, `embed_model`로 필터, 한국어 trigram은 클러스터 ctype `en_US.utf8`에 의존 |
| 참고 | `vite preview`(`WEB_PREVIEW_PORT`)에서는 `/api`가 지원되지 않는다 (421). api 허용 목록에 preview 포트가 없는 것이 의도다 ([ADR-020](DECISIONS.md)) |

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
| 2026-11-29 | 브라우저 QA | M0 보강에서는 재실행 안 함 (UI 변경 없음). 프록시는 curl·api 로그로 확인: api가 Host `127.0.0.1:5173`/`localhost:5173`을 봄, 외부 Host는 Vite 403 / api 421 |
| 2026-11-29 | code-reviewer / security-reviewer / db-reviewer (M0 보강, 2라운드) | `No blocking findings` / `No security blockers` (최종 0건) / `No DB blockers` |
| 2026-11-29 | M0 기반: `make test` 49 파일 / 712 테스트, 브라우저 QA 1차 `Not ready` → 수정 후 `QA passed` | 통과 (커밋됨) |
| 2026-11-29 | mflux 0.24.0 `mflux-generate-flux2 --model flux2-klein-4b --quantize 4` 768×768 4단계 (참고/검증 환경: M1 Pro) | 33~37초, 품질 양호 (상세는 [이미지 생성](design/IMAGE_GENERATION.md)) |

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
