# M1 PR2: 변경 요청 가드 + 페르소나

최종 수정: 2026-11-29

## 개요

상태: 완료 (병합됨, 이슈 #5 / PR #6)

M1 대화 마일스톤의 7개 PR 중 두 번째(I2)다. 브랜치 `feature/m1-mutation-guard-personas`, 이슈 #5 / PR #6으로 `develop`에 병합되었다. 변경 요청 가드(CSRF 방어)를 도입하고, 첫 변경 엔드포인트로 페르소나 CRUD(`/api/personas`)와 `/settings`의 페르소나 UI를 만든다. 소유자 결정으로 페르소나 삭제는 soft delete이며 마이그레이션 `0003`이 추가되었다.

관련 결정: [ADR-024](../DECISIONS.md), [ADR-025](../DECISIONS.md), [ADR-026](../DECISIONS.md), [ADR-019](../DECISIONS.md)(종료), M1 동작 결정 [D6, D11](../REQUIREMENTS.md#m1-동작-결정). API는 [API 명세](../API.md#변경-요청-가드-m1-i2), 스키마는 [데이터 모델](../DATA_MODEL.md).

## 요구사항

인수 기준 (승인된 계획):

- AC2.1 `POST`/`PUT`/`PATCH`/`DELETE`에 `Origin: http://evil.example`이면 403 `FORBIDDEN`이고 DB 변경이 없다. `Origin` 없이 `Sec-Fetch-Site: cross-site`(및 `same-site`, 헤더 없음)도 403. 허용 출처(`http://` + `allowedHosts` 항목, 대소문자 무시)는 통과하고, `Origin` 없이 `Sec-Fetch-Site`가 `same-origin`/`none`이면 통과.
- AC2.2 `text/plain`, `application/x-www-form-urlencoded` 본문은 415 `UNSUPPORTED_MEDIA_TYPE`. `application/json; charset=utf-8`은 허용. `Content-Type` 없는 본문 없는 `DELETE`는 허용. `GET`/`HEAD`/`OPTIONS`(`/api/health` 포함)는 영향 없음.
- AC2.3 유효한 `POST`는 201 `Persona`. 빈/공백 이름은 400 `VALIDATION_FAILED`(path `name`). 이름 80자 초과, 설명 2000자 초과, 알 수 없는 키, 형식이 잘못된 id는 400. 없는 id는 404.
- AC2.4 토글 후 기본 페르소나는 정확히 1개. 첫 페르소나는 자동으로 기본이 되지 않는다. 20개 병렬 기본 설정도 500 없이 정확히 1개의 `is_default=true`를 남긴다.
- AC2.5 `DELETE`는 204(본문 없음). soft delete(`deleted_at` 설정, `is_default=false`), `chat_sessions.persona_id`는 삭제된 대화 포함해 같은 트랜잭션에서 `NULL`. 목록에서 제외, 삭제된 것에 대한 `PATCH`/`DELETE`는 404. UI 대화상자에 이름과 영향받는 대화 수 표시.
- AC2.6 빈 상태에 생성 버튼, 모든 컨트롤에 레이블, 키보드만으로 조작 가능.

## 구현 계획

- 보안 리뷰: 필요 / DB 리뷰: 필요 / QA: 필요
- 소유자 승인: 페르소나 삭제는 **soft delete**(원래 계획의 하드 삭제에서 변경), 마이그레이션 `0003` 승인(옵션 B: 부분 유니크 기본 인덱스와 CHECK 유지, 같은 트랜잭션에서 `chat_sessions.persona_id`를 앱이 `NULL`로 — FK `SET NULL`은 soft delete에서 동작하지 않음), 새 의존성 없음, `Idempotency-Key` 테이블은 I6으로 이월.
- 변경 요청 가드: `apps/api/src/common/mutation-guard.ts`를 `app.factory.ts`의 `registerHostAllowlist` 바로 다음에 등록 (순서 421 → 403/415 → 라우팅). 순수 함수 `evaluateMutationRequest`, 허용 출처는 `buildAllowedOrigins(allowedHosts)` (`.env`/`ServerEnv` 변경 없음). `@lcc/shared`의 `API_ERROR_CODES`에 `FORBIDDEN`, `UNSUPPORTED_MEDIA_TYPE`, `NOT_FOUND`, `CONFLICT` 추가, 예외 필터가 이 상수를 사용.
- 저장소: `@lcc/db`의 `createPersonaRepository(db)` (`list`/`create`/`update`/`remove`, `Result`와 `not_found`/`conflict`), 새 core 포트 없음. 기본 설정은 owner 행 `FOR NO KEY UPDATE`로 직렬화 ([ADR-025](../DECISIONS.md)). api는 `PERSONA_REPOSITORY`, `CURRENT_USER`(`LOCAL_USER_ID`) 토큰 사용.
- 마이그레이션: drizzle-kit이 `0003_personas_soft_delete`를 생성 (직접 수정 없음). `make db-drift` 통과 필수.
- 소유: `backend-developer`(`packages/shared`, `packages/db`, `apps/api`), `frontend-developer`(`apps/web/src`), `test-engineer`(모든 테스트).

## 구현 내역

변경 범위 (경로는 저장소 루트 기준):

**공유 계약 (`packages/shared`)**
- `src/personas.ts`(신규): `PersonaNameSchema`(trim, 1~80자), `PersonaDescriptionSchema`(≤2000자), NUL 거부(메시지 "사용할 수 없는 문자가 포함되어 있습니다."), `CreatePersonaRequestSchema`/`UpdatePersonaRequestSchema`(strict 객체, 수정은 최소 1개 필드), `PersonaSchema`, `PersonaListResponseSchema`.
- `src/api-error.ts`: 에러 코드 4개 추가. `src/index.ts`: export.

**DB (`packages/db`)**
- `src/schema/users.ts`: `personas.deletedAt`, 부분 인덱스 `personas_owner_created_idx`, CHECK `personas_deleted_not_default_check` (`personas_owner_default_uq`는 변경 없음).
- `migrations/0003_personas_soft_delete.sql`, `migrations/meta/0003_snapshot.json`, `_journal.json`(생성물).
- `src/repositories/personas.ts`, `src/repositories/pg-error.ts`(에러 또는 `cause`에서 SQLSTATE/constraint 추출), `src/index.ts` export.
- `src/schema/characters.ts`: 카드 가져오기 주석 "M3"를 "M5"로 정정 (주석만).

**API (`apps/api`)**
- `src/common/mutation-guard.ts`(신규), `src/app.factory.ts`(훅 등록), `src/common/api-exception.filter.ts`(코드 상수 사용).
- `src/infra/current-user.module.ts`(`CURRENT_USER`), `src/personas/{personas.module,personas.service,personas.controller}.ts`, `src/app.module.ts`(`PersonasModule`).
- 엔드포인트: `GET`/`POST /api/personas`, `PATCH`/`DELETE /api/personas/:id` (201/200/204, 404 `Persona not found`, 409 `Persona was changed concurrently`). 자세한 내용은 [API 명세](../API.md).

**웹 (`apps/web/src`)**
- `api/client.ts`: `sendJson`, `sendNoContent` 추가 (`fetchJson`의 GET 요청 초기화는 그대로, 본문이 있을 때만 `Content-Type`). `api/personas.ts`: 쿼리/뮤테이션 훅 (`['personas']` 키, 404도 무효화).
- `lib/field-errors.ts`(zod 이슈·서버 `details`를 필드 오류로 매핑), `components/ui/{input,textarea}.tsx`, `components/ConfirmDialog.tsx`(네이티브 `<dialog>`, 초기 포커스 "취소", 닫힘 시 트리거로 포커스 복귀, 요청 중 버튼·Esc 차단, `nativeCloseCount`로 브라우저가 강제로 닫은 경우 다시 열기).
- `features/settings/SettingsPage.tsx`, `features/settings/personas/{PersonaSection,PersonaForm,PersonaListItem,DeletePersonaDialog,messages}.ts(x)`: 목록, 인라인 생성/수정 폼, 기본 설정/해제, 삭제 대화상자, `aria-live` 상태 메시지.

**테스트 (`test-engineer`)**: 신규 7개 파일과 기존 파일 갱신은 [테스트 전략](../TESTING.md#m1-i2에서-추가된-테스트-2026-11-29) 참고. `apps/web/test/dialog-polyfill.ts`는 jsdom에 없는 `showModal`/`close`를 채운다.

**문서**: `API.md`, `ARCHITECTURE.md`, `DATA_MODEL.md`, `DECISIONS.md`(ADR-024~026, ADR-019 종료), `REQUIREMENTS.md`(D6/D11 보충), `TESTING.md`(QA 시나리오), `PROJECT_STATUS.md`, `design/RUNBOOK.md`(`curl`의 `Origin`, `make migrate`로 `0003` 적용, `down -v`는 페르소나 데이터 삭제).

## 검증 이력

### 1회차

| 항목 | 결과 |
|---|---|
| `make test` | 71 파일 / 1587 테스트 통과 |
| typecheck / lint / `make db-drift` / web build | 통과 |
| 브라우저 QA | 기능 통과. 결함 3건: **D1 (MEDIUM)** 기본 토글이 요청 중 `disabled`를 써서 포커스를 잃음, **D2 (LOW)** 공백 없는 80자 이름이 375px에서 넘침, **D3 (LOW)** 오래된 필드 오류·상태 메시지가 남음 |
| 설계 변경 | 소유자가 페르소나 삭제를 하드 삭제에서 soft delete로 변경 → 마이그레이션 `0003` (승인, 옵션 B) |

### 2회차

| 항목 | 결과 |
|---|---|
| 수정 | D1(`aria-disabled`/`aria-busy`), D2(`overflow-wrap`, `min-w-0`), D3(오류·상태 해제) |
| `make test` | 71 파일 / 1598 테스트 통과 |
| 브라우저 QA 재확인 | D1~D3 통과 (Ready for acceptance). 삭제 대화상자의 N>0 문구는 실행하지 못함 (대화 생성 불가, I4 이후) |
| 코드 리뷰 | `No blocking findings`. LOW: `ConfirmDialog`가 요청 중 브라우저에 의해 강제로 닫히면 대화상자가 사용 불가 상태로 남음 |
| 보안 리뷰 | `No security blockers`. LOW: NUL이 SQLSTATE 22021로 500이 됨, 에러 로그에 쿼리 파라미터가 포함될 수 있음 |
| DB 리뷰 | `No DB blockers`. LOW: `DATA_MODEL.md`가 구현과 어긋남 (이 문서 갱신에서 반영) |

### 3회차

| 항목 | 결과 |
|---|---|
| 수정 | LOW 2건: `ConfirmDialog` 재열기(`nativeCloseCount`), 이름·설명의 NUL 거부 refine (400) |
| typecheck / lint / vitest / `make db-drift` / web build | 통과. vitest 71 파일 / 1617 테스트 |
| 코드 재검토 | `No blocking findings` |
| 보안 재검토 | `No security blockers` |
| QA 회귀 확인 | 통과 (Ready for acceptance): 삭제 대화상자 Esc·취소·확인 후 포커스, 요청 중 Esc 두 번에도 대화상자 유지, 실패 시 대화상자 안에 오류 표시 후 재열기 정상, 이름·설명 NUL → 400 `VALIDATION_FAILED`(500·ERROR 로그 0건), 콘솔 오류 0. 대화 N>0 삭제 문구는 미확인(I4 이후) |

## 커밋

브랜치 `feature/m1-mutation-guard-personas`, 이슈 #5 / PR #6으로 병합됨 (Squash and merge). 해시는 문서에 적지 않는다.

## 후속 작업

- ~~커밋 후 이슈·PR 게시~~ 완료 (이슈 #5 / PR #6, 병합됨).
- I4: 세션 생성 트랜잭션에서 페르소나를 `SELECT ... FOR SHARE`(`deleted_at IS NULL`)로 잠그고 경쟁 테스트 추가 (`FOR KEY SHARE`는 부족, [ADR-026](../DECISIONS.md)). 삭제 대화상자 "대화 N개" 문구(N>0)를 브라우저로 확인.
- ~~예외 필터가 DB 에러를 로그에 남길 때 `pgErrorCode`/`constraint`만 남기도록 정리~~ **해소됨 (I3, 2026-11-29)**: `internalErrorLog`가 `errName`/`pgCode`/`constraint`/스택 프레임만 남기고 메시지·`cause`는 남기지 않는다 ([기록](2026-11-29-m1-character-crud.md)).
- pino-http 요청 직렬화기는 `host`만 정제하고 `origin`/`sec-fetch-site`는 원문으로 남으므로 `sanitizeHeaderForLog` 적용 검토.
- M7: soft delete된 페르소나의 Purger 물리 삭제.
- D6 참고: 페르소나를 수정하면 그 페르소나를 쓰는 세션의 이후 턴에 영향이 있다.
- I6: `Idempotency-Key` 저장 테이블 (I2에서 이동).
