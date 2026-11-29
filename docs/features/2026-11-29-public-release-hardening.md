# 공개 저장소 전환 보강

최종 수정: 2026-11-29

## 개요

상태: 완료

저장소를 누구나 쓸 수 있는 공개 GitHub 저장소로 전환하기 위한 보강 작업. 개인·머신 고유 정보 제거, 호스트 포트 환경 변수화, 웹(Vite) 설정의 루트 `.env` 단일 로딩, `.gitignore` 강화를 포함한다. 결정 배경은 [ADR-020](../DECISIONS.md).

## 요구사항

- 범위
  - 문서에서 사용자 이름이 포함된 절대 경로, 소유자 고유의 로컬 환경 정보(다른 프로젝트·컨테이너의 사용 중 포트 등)를 제거한다. 하드웨어(Apple M1 Pro 16GB)는 "참고/검증 환경"으로만 표기한다.
  - compose 호스트 포트를 env로 바꾼다: `POSTGRES_HOST_PORT`(기본 15432), `KAFKA_HOST_PORT`(기본 19092, 광고 리스너 포함), `KAFKA_UI_HOST_PORT`(기본 18080). 바인드 주소는 `127.0.0.1`로 고정하고 env로 바꿀 수 없다.
  - kafka-ui는 `KAFKA_CLUSTERS_0_READONLY: "true"`(인증 없음, 읽기 전용). 사용 후 `make down`.
  - `apps/web/vite.config.ts`는 루트 `.env`와 `process.env`(우선)만 읽고(빈 값은 미설정), `WEB_DEV_PORT`(5173), `WEB_PREVIEW_PORT`(4173), `API_PORT`/`API_HOST`(프록시 대상)를 사용한다.
  - `.gitignore` 강화.
  - 공개 전 커밋 이력의 개인 정보(작성자 이메일, 홈 경로)를 히스토리 재작성으로 제거한다.
- 비범위: 바인드 주소 env화, `vite preview`의 `/api` 지원, M1 기능.
- 인수 기준
  - 문서 전체에 홈 경로, 사용자 식별 정보, 다른 프로젝트 이름, 소유자 환경의 포트 번호가 없다.
  - `DATABASE_URL`/`KAFKA_BROKERS` 포트와 호스트 포트 변수의 일치 요구가 문서화된다.
  - `vite build`가 루트 `.env`의 `NODE_ENV`에 영향받지 않는다.
  - 테스트·리뷰 통과.

## 구현 계획

- 보안 리뷰: 필요 / DB 리뷰: 불필요 / QA: 불필요 (UI 변경 없음) (계획 단계 플래그는 메인 세션이 확정, 이 항목은 현재까지 알려진 값 기준)

## 구현 내역

### 설정·코드

- `docker-compose.yml`: 호스트 포트 `127.0.0.1:${POSTGRES_HOST_PORT:-15432}:5432`, `127.0.0.1:${KAFKA_HOST_PORT:-19092}:19092`(광고 리스너도 같은 변수), `127.0.0.1:${KAFKA_UI_HOST_PORT:-18080}:8080`. kafka-ui `KAFKA_CLUSTERS_0_READONLY: "true"`.
- `apps/web/vite.config.ts`, `apps/web/vite.env.ts`: 루트 `.env` + `process.env`만 읽는다 (`.env.local`, `.env.[mode]` 미사용). `root`는 `apps/web`로 고정. Vite `loadEnv`/`envDir`은 의도적으로 쓰지 않는다 (루트 `.env`의 `NODE_ENV=development`가 `vite build`를 개발 빌드로 바꾸는 문제, 아래 검증 1회차 HIGH 지적). 프록시 대상: `API_HOST`가 와일드카드·비루프백이면 `127.0.0.1`, `::1`이면 `[::1]`.
- `vite preview`는 `/api`를 지원하지 않는다 (421). `changeOrigin`/`allowedHosts` 우회 금지.
- `.gitignore`: `.env`, `.env.*`(`.env.example` 예외), `.envrc`, `*.pem`/`*.key`/`*.p12`/`*.pfx`, `.claude/settings.local.json`, `.idea/`, `.vscode/`, 루트 고정 모델 캐시 패턴.

### 문서

- 개인·머신 고유 정보 제거: `PROJECT_CONTEXT.md`(절대 경로, 포트 목록), `DECISIONS.md` ADR-009, `design/RUNBOOK.md`. 하드웨어 표기는 "참고/검증 환경"으로 통일.
- 환경 변수 표·포트 표 갱신: `PROJECT_CONTEXT.md`, `design/RUNBOOK.md`, `ARCHITECTURE.md`.
- "WEB_DEV_PORT는 vite 하드코딩 5173과 일치" 서술을 갱신하고, 이력 문서([M0 보강](2026-11-29-m0-hardening.md))에는 "대체됨" 주석을 추가했다.
- [ADR-020](../DECISIONS.md) 추가.
- 커밋 해시 표기를 제거하고 단일 초기 커밋 게시 사실로 교체.
- 예시 값 정리: [2회차](#2회차-예시-값-정리) 참고.

### API·데이터 변경

없음 (API 계약·DB 스키마 변경 없음).

## 검증 이력

### 1회차

| 항목 | 결과 |
|---|---|
| `make test` (첫 실행) | 57 파일 / 1076 테스트 통과 |
| 코드 리뷰 (1라운드) | `Changes required`: HIGH 지적 1건 (루트에 Vite `loadEnv`/`envDir`을 쓰면 프로덕션 빌드가 개발 빌드가 됨). 1회차 수정 사이클에서 해결 (`loadEnv`/`envDir` 미사용) |
| 보안 리뷰 | `No security blockers`. 공개 전 필수 조치: 커밋 이력의 개인 정보(작성자 이메일, 홈 경로) 제거 → 이 문서 정리와 히스토리 재작성(중립 이메일 사용)으로 처리 |
| 수정 후 재검증: test | 58 파일 / 1102 테스트 통과, typecheck·lint(경고 0) 통과. 회귀 테스트(루트 `.env`에 `NODE_ENV=development`가 있어도 production 빌드 유지)가 이전 `envDir` 방식을 잡아내는지 변이 검사로 확인 |
| 코드 리뷰 (2라운드) | `No blocking findings`. 실제 `vite build` 결과물에 `jsxDEV`가 없음을 확인. LOW 1건(RUNBOOK의 Ollama 포트 문구) 반영 |
| 보안 재검토 | `No security blockers`. 작업 트리 개인 정보·토큰 스캔 깨끗함 |
| DB 리뷰 | 해당 없음 (DB 변경 없음) |
| 브라우저 QA | 해당 없음 (화면 변경 없음, 설정만 변경) |


### 2회차 (예시 값 정리)

변경: `.env.example`의 `POSTGRES_USER=example_user`, `POSTGRES_PASSWORD=example_password`, `DATABASE_URL=postgres://example_user:example_password@127.0.0.1:15432/lcc` (`POSTGRES_DB=lcc`, `KAFKA_CLIENT_ID=lcc` 유지). 테스트는 `example-*` 비밀 값, `example_user`/`example_test_password`(testcontainers), 예약 도메인 `.example`/`.invalid`, 문서용 IP 대역(192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24)만 사용. `infra-config.test.ts`가 `.env.example`의 자격 증명성 키 값에 `example` 포함을 강제. 규칙은 [ADR-020](../DECISIONS.md) 7항. 기존 사용자는 이미 초기화된 Postgres 볼륨의 사용자·비밀번호가 유지되므로 기존 `.env` 값을 유지하거나 `docker compose down -v`(로컬 DB·Kafka 데이터 삭제)로 재초기화한다.

| 항목 | 결과 |
|---|---|
| `make test` | 58 파일 / 1103 테스트 통과 |
| 테스트 결함 (수정됨) | `ALTER ROLE`이 `lcc`로 하드코딩되어 있었음 → `TEST_POSTGRES_USER` 상수 사용으로 수정 |
| 코드 리뷰 | `No blocking findings`. LOW 3건(예약되지 않은 `evil.com` 픽스처, RUNBOOK 문구, `down -v`가 Kafka 데이터도 지운다는 안내 누락) 반영 |
| 보안 리뷰 | `No security blockers`. 작업 트리 전체에서 이름·로그인·이메일·홈 경로·사설 IP·실제 같은 자격 증명·토큰 패턴 0건, 누출 검사 테스트 약화 없음 |
| DB 리뷰 | 해당 없음 (DB 스키마 변경 없음) |
| 브라우저 QA | 해당 없음 (화면 변경 없음) |

## 커밋

작업 당시 커밋 메시지는 "공개 저장소 준비: 포트 환경 변수화, 개인 정보 제거, .gitignore 강화"였다. 이후 첫 push 전에 소유자 결정으로 전체 이력을 **하나의 초기 커밋**으로 합쳐 중립 신원으로 게시했다. M0 / M0 보강 / 공개 준비 단계 구분은 `docs/features`의 기능 기록에만 남는다. 해시는 적지 않는다.

## 후속 작업

- M1 대화 착수 ([프로젝트 현황](../PROJECT_STATUS.md)).
