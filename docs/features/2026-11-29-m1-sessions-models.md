# M1 PR4: 세션·모델 선택

최종 수정: 2026-11-30

## 개요

상태: 완료 (병합됨, 이슈 #9 / PR #10)

M1 대화 마일스톤의 7개 PR 중 네 번째(I4)다. 브랜치 `feature/m1-sessions-models`, 이슈 #9 / PR #10으로 병합되었다. 대화(세션) 생성·목록·조회·수정·삭제(`/api/sessions`), 활성 경로 메시지 조회, 모델 목록(`GET /api/models`), 웹의 "새 대화" 대화상자·대화 화면(`/sessions/$id`)·홈 "최근 대화"·캐릭터 상세의 대화 목록을 만든다. 마이그레이션은 없다 (롤백은 PR 되돌리기). 메시지 전송·스트리밍은 I6 범위다.

관련 결정: [ADR-031](../DECISIONS.md)(세션 생성 잠금·오류 우선순위), [ADR-032](../DECISIONS.md)(첫 인사 원문 저장 + 표시 시점 치환), [ADR-033](../DECISIONS.md)(`/api/models`·Ollama 클라이언트 공유), 이어받은 [ADR-026](../DECISIONS.md)·[ADR-028](../DECISIONS.md), M1 동작 결정 [D5, D6, D10, D11, D12, D16](../REQUIREMENTS.md#m1-동작-결정). API는 [API 명세](../API.md#대화세션-m1-i4), 저장소 동작은 [데이터 모델](../DATA_MODEL.md#세션-생성조회-m1-i4).

## 요구사항

소유자 결정 (2026-11-29, 질문 Q1~Q5 모두 권장안 A):

- **Q1 = A (첫 인사)**: 선택한 첫 인사를 **원문 그대로** 첫 `messages` 행(`role` assistant, `status` complete, `parent_id` NULL, `model_profile_id` NULL, UUIDv7)으로 저장하고 같은 트랜잭션에서 `chat_sessions.active_leaf_id`를 그 메시지로 설정한다. 빈 첫 인사는 메시지를 만들지 않고 `active_leaf_id`는 NULL이다. `{{char}}`/`{{user}}`는 표시 시점에 현재 캐릭터 이름과 페르소나 이름으로 치환한다 (페르소나가 없으면 고정된 버전의 `lang`이 `ko`일 때 "사용자", 그 외 "User"). 하나의 공유 순수 함수(I5 프롬프트 조립에서 재사용), 대소문자 무시, 한 번만 치환, 평문 출력.
- **Q2 = A (새 대화 UI)**: 캐릭터 상세의 "새 대화"가 대화상자를 연다. 페르소나(기본 페르소나 미리 선택, "페르소나 없음" 가능), 모델(`defaults.chat` 미리 선택 + "(기본)", chat 용도 프로필만, 알려진 미설치는 "(미설치)"로 비활성화하고 `ollama pull` 안내), 첫 인사 선택(0 = 첫 인사, i ≥ 1 = 대체 인사 i, 긴 미리보기는 줄임 + 펼치기). 한 번의 확인으로 생성.
- **Q3 = A (목록)**: 홈 "최근 대화"는 모든 캐릭터의 최근 20개, 캐릭터 상세는 그 캐릭터의 모든 대화 (`GET /api/sessions?characterId=`).
- **Q4 = A (모델 검증)**: 서버는 `modelProfileId`가 레지스트리에 있고 chat 프로필이며 `chat` 용도인지만 검증하고 설치 여부는 보지 않는다. UI는 알려진 미설치를 비활성화하고, Ollama가 꺼져 있으면 모든 chat 모델을 활성화하며 "Ollama에 연결할 수 없어 설치 여부를 확인하지 못했습니다" 경고를 보인다. 생성은 Ollama에 의존하지 않는다.
- **Q5 = A (삭제)**: 대화 삭제는 대화 화면 헤더에서만, 표시 제목이 들어간 확인 대화상자 뒤에 하고 홈으로 이동하며 안내를 보인다. 삭제 중 404는 "이미 삭제된 대화입니다." 안내와 함께 홈으로 이동한다.

범위 (요약):

- API: `POST /api/sessions`(strict `{ characterId, characterVersionNo, personaId?, modelProfileId?, greetingIndex? }`, 201), `GET /api/sessions`(`?characterId=`, `?limit=`, `last_active_at` 내림차순·`id` 오름차순, 마지막 메시지 원문 미리보기), `GET /api/sessions/:id`, `PATCH /api/sessions/:id`(strict `{ title?, modelProfileId? }`, 최소 1개, `last_active_at` 불변), `DELETE /api/sessions/:id`(soft delete 204, 메시지 유지), `GET /api/sessions/:id/messages`(활성 경로, `?before=`/`?limit=`은 I6용 예약 → 400), `GET /api/models`(레지스트리 + 설치 여부, Ollama 장애 시 200·`installed: null`, `HEALTH_TIMEOUT_MS`로 제한). `rerank_mode`는 M6 전까지 건드리지 않고 `PATCH`는 400.
- 웹: 캐릭터 상세 "새 대화" 대화상자와 대화 목록, `/sessions/$id`(제목 인라인 수정, 캐릭터 링크, 페르소나/"페르소나 없음", 모델 선택 + 안내 + 실패 시 되돌림, 삭제, 첫 인사 말풍선, 입력창 없음과 "메시지 전송은 아직 지원되지 않습니다"), 홈 "최근 대화". 기본 제목은 클라이언트가 "<캐릭터 이름> · <Intl ko-KR dateStyle medium timeStyle short>"로 만든다. 대화 변경 후 대화 목록, 캐릭터 상세(`sessionCount`), 페르소나(`sessionCount`)를 무효화한다.
- 동시성(필수, I2·I3 후속 이월): 생성 트랜잭션은 캐릭터 → 페르소나 순서로 단일 테이블 `FOR SHARE`, 버전은 별도 문장, 모든 세션 읽기·수정 경로에 `deleted_at` 조건과 캐릭터 조인. 경쟁 테스트(생성 대 페르소나 삭제 / 캐릭터 삭제 / 발행, 500·40P01 없음, 잠금 SQL 텍스트).

인수 기준 AC1~AC32 요약: AC1~AC7 생성 의미·검증·404·409·Ollama 채팅 호출 없음, AC8~AC12 잠금과 경쟁, AC13 모든 경로의 가시성 조인, AC14 목록 정렬·미리보기, AC15 조회 404 규칙, AC16 `PATCH`, AC17 `DELETE`, AC18 Host 허용 목록·변경 요청 가드, AC19~AC20 `/api/models` 정상·장애(시간 제한), AC21 메시지, AC22~AC29 웹 동작(더블 클릭 시 `POST` 1회, `aria-disabled`/`aria-busy`, 404/409 한국어 메시지와 다시 불러오기, 375px 가로 스크롤 없음, 대화상자 포커스), AC30 이월된 "대화 N개" 문구의 브라우저 QA, AC31 삭제된 페르소나 → "페르소나 없음", AC32 axe 위반 0(라이트·다크)과 콘솔 오류 없음.

범위 밖: 메시지 전송·SSE·`Idempotency-Key`·Ollama 채팅(I6), 프롬프트 조립·컨텍스트(I5), 취소·재개(I7), 재생성·수정·분기·스와이프(M2), 리랭크(M6), 전역 기본 모델 UI, 생성 후 페르소나 변경, 세션의 버전 업그레이드, 복원·물리 삭제, 아바타, 마크다운.

## 구현 계획

- 보안 리뷰: 필요 / DB 리뷰: 필요 / QA: 필요
- 소유: `backend-developer`(`packages/shared`, `packages/adapters`, `packages/db`, `apps/api`, `.env.example` 주석), `frontend-developer`(`apps/web/src`), `test-engineer`(모든 테스트). 문서는 `documentation-manager`.
- 소유자 결정과 범위는 위 "요구사항"에 적었다. 마이그레이션 없음, 새 운영 의존성 없음.
- 핵심 설계: 생성은 한 트랜잭션에서 캐릭터 `FOR SHARE` → 별도 문장의 버전 읽기 → 페르소나 `FOR SHARE` → 세션 INSERT → 첫 인사 메시지 INSERT + `active_leaf_id` 갱신. 오류 우선순위는 스키마 400 → 모델 400 → 404 캐릭터 → 409 → 400 첫 인사 → 404 페르소나. Ollama 클라이언트는 `OllamaModule`로 health와 models가 공유하고 `GET /api/models`는 `HEALTH_TIMEOUT_MS`로 제한. 매크로 치환은 `@lcc/shared`의 순수 함수.

## 구현 내역

변경 범위 (경로는 저장소 루트 기준):

**공유 계약 (`packages/shared`)**
- `src/sessions.ts`(신규): 상수(`SESSION_TITLE_MAX_LENGTH` 80, `SESSION_LIST_MAX_LIMIT` 200, `SESSION_LIST_DEFAULT_LIMIT` 200, `SESSION_MESSAGE_PREVIEW_LENGTH` 200), `SessionTitleSchema`, `CreateSessionRequestSchema`, `UpdateSessionRequestSchema`, `SessionListQuerySchema`, `SessionMessagesQuerySchema`(빈 strict 객체), 응답 스키마(`Session`, `SessionSummary`, `SessionListResponse`, `SessionMessage`, `SessionMessageListResponse`).
- `src/models.ts`(신규): `ModelListItemSchema`, `ModelListResponseSchema`, `MODEL_OLLAMA_STATUSES`.
- `src/macros.ts`(신규): `substituteMacros`, `macroUserName`, `DEFAULT_USER_NAME_KO`/`DEFAULT_USER_NAME_OTHER`. `src/index.ts` export.

**어댑터 (`packages/adapters`)**: `src/config/models-config.ts`에 `selectableChatProfile`(레지스트리에서 chat 프로필 + 용도 확인).

**DB (`packages/db`)**: `src/repositories/sessions.ts`(신규) `createSessionRepository(db)`의 `create`/`list`/`get`/`update`/`remove`/`listActivePath`, `src/index.ts` export. 잠금·가시성·정렬 상세는 [데이터 모델](../DATA_MODEL.md#세션-생성조회-m1-i4).

**API (`apps/api`)**
- `src/sessions/{sessions.module,sessions.controller,sessions.service}.ts`(신규), `src/models/{models.module,models.controller,models.service}.ts`(신규), `src/infra/ollama.module.ts`(신규, `OLLAMA_HTTP_CLIENT` + `OllamaModule`). `src/health/health.module.ts`, `src/health/probes/ollama.probe.ts`는 클라이언트 토큰을 infra에서 가져오도록 바뀜 (`ollamaHttpClientProvider` 제거, `compareModels`/`ollamaErrorCode`는 유지). `src/personas/personas.service.ts`는 `PERSONA_NOT_FOUND_MESSAGE`를 export. `src/app.module.ts`, `.env.example`(`HEALTH_TIMEOUT_MS` 주석만).
- 엔드포인트: [API 명세](../API.md#대화세션-m1-i4), [`GET /api/models`](../API.md#get-apimodels).

**웹 (`apps/web`)**
- `src/api/{sessions,models}.ts`(신규): 쿼리 키(`['sessions']`, `['sessions','list',{characterId?,limit?}]`, `['sessions','detail',id]`, `['sessions','detail',id,'messages']`, `['models']`), 조회·생성·수정·삭제 훅. **모든 대화 수정은 하나의 전역 TanStack mutation scope `{ id: 'session-update' }`로 직렬화**되고, `onSuccess`는 항상 응답을 상세 캐시에 쓴다. `src/api/characters.ts`는 `retryUnlessNotFound`를 export, `src/api/personas.ts` 소폭 변경.
- `src/components/ui/select.tsx`(신규, 네이티브 `<select>` 래퍼, 새 의존성 없음), `src/components/PlaceholderPage.tsx`(삭제).
- `src/features/sessions/{display,messages}.ts`, `NewSessionDialog.tsx`, `SessionList.tsx`, `SessionPage.tsx`, `SessionNotFound.tsx`(신규/교체), `src/features/home/HomePage.tsx`("최근 대화", `HOME_RECENT_SESSIONS_LIMIT = 20`), `src/features/characters/CharacterDetailPage.tsx`("새 대화" 기본 버튼, "캐릭터 편집"은 보조 스타일, "이 캐릭터와의 대화" 목록).
- 모델 목록이 로딩 중이거나 실패하면 모델 선택을 비활성화하고(대화상자는 단일 "기본 모델" 폴백 옵션, 대화 화면은 목록 실패 안내) 안내 문구를 `aria-describedby`로 연결한다. 대화상자의 페르소나 조회는 `retry: false`.

**테스트**: 신규 12개 파일과 갱신 목록은 [테스트 전략](../TESTING.md#m1-i4에서-추가된-테스트-2026-11-29). 웹 기존 테스트 19건은 홈·캐릭터 상세가 새 GET을 호출하고 `PlaceholderPage`가 사라진 데 따른 정확한 호출 단언 갱신이다 (테스트 삭제·완화 없음).

**문서**: `API.md`(대화·모델 절), `DATA_MODEL.md`("세션 생성·조회 (M1 I4)"), `DECISIONS.md`(ADR-031~033, ADR-011/026/028 갱신), `PROJECT_STATUS.md`, `PROJECT_CONTEXT.md`, `REQUIREMENTS.md`(D5/D6/D10/D11/D12/D16 구현 메모), `TESTING.md`, `ARCHITECTURE.md`, `design/LLM_AND_MODELS.md`.

### API·데이터 변경

- API: 신규 엔드포인트 6종(`/api/sessions` 4경로 + `/api/sessions/:id/messages` + `/api/models`), 에러 메시지 `Session not found` 추가. 기존 엔드포인트 계약 변경 없음.
- 데이터: **마이그레이션 없음**. `make db-drift` 변화 없음. 기존 `chat_sessions`/`messages`를 쓰며, 목록 정렬은 기존 인덱스 `chat_sessions_owner_last_active_idx`의 순서(`DESC NULLS LAST`)에 맞췄다.
- 환경 변수: 신규 없음. `HEALTH_TIMEOUT_MS`가 `/api/models`도 제한한다.

## 검증 이력

### 1회차

| 항목 | 결과 |
|---|---|
| `make test` | 100 파일 / 2825 테스트 통과 (typecheck, lint 포함) |
| 브라우저 QA | Ready for acceptance. 시나리오 10개 통과, LOW 메모 |
| 코드 리뷰 | `No blocking findings`. LOW 4건 |
| 보안 리뷰 | `No security blockers`. 지적 없음, 잔여 LOW 2건 |
| DB 리뷰 | `No DB blockers`. MEDIUM 2건, LOW 2건 (목록 `ORDER BY`가 인덱스 순서(`DESC NULLS LAST`)와 달라 인덱스를 쓰지 못함 등) |

### 2회차 (리뷰 반영)

| 항목 | 결과 |
|---|---|
| 수정 | 목록 정렬을 `last_active_at desc nulls last, id asc`로 변경하고 EXPLAIN 테스트 추가 (DB MEDIUM). 수정 후 재조회에서 대화가 보이지 않으면(두 문장 사이에 캐릭터 soft delete) 500 대신 `not_found`. 웹: 대화 변경의 겹침 표시 처리, 대화상자의 모델 선택 폴백 비활성화·안내 연결, 페르소나 조회 `retry: false`. DB 경쟁 테스트는 전용 넓은 풀과 생성·삭제 교차 배치, `waitForLockWaiter` 조임 |
| `make test` | 100 파일 / 2833 테스트 통과 |
| 브라우저 QA 집중 | Ready for acceptance |
| DB 재검토 | `No DB blockers`. LOW 1건 (테스트 강도) |
| 코드 재검토 | **`Changes required`**. HIGH: 겹침 표시 로직이 제목·모델 두 변경을 모두 잃을 수 있음. LOW: 대화 화면의 `aria-describedby` 누락 |

### 3회차 (변경 직렬화 수정)

| 항목 | 결과 |
|---|---|
| 수정 | 겹침 표시 방식을 버리고 모든 대화 수정을 **하나의 전역 mutation scope `{ id: 'session-update' }`로 직렬화**. `onSuccess`는 항상 응답을 상세 캐시에 쓴다 (마지막으로 적용되는 응답이 서버 최종 상태). 대화 화면에도 모델 목록 실패 안내를 `aria-describedby`로 연결 |
| `make test` | 100 파일 / 2836 테스트 통과 |
| 브라우저 QA 집중 | Ready for acceptance |
| 코드 재검토 | `No blocking findings`. LOW(참고): `onSettled`가 목록 무효화를 기다림 |
| 보안 리뷰 | 재실행하지 않음 (3회차 변경은 웹 상태 관리뿐이며 보안 표면 없음) |

## 커밋

브랜치 `feature/m1-sessions-models`. 이슈 #9 / PR #10으로 `develop`에 병합되었다. 해시는 문서에 적지 않는다.

## 후속 작업

전체 목록은 [프로젝트 현황의 I4 후속 작업](../PROJECT_STATUS.md#i4-후속-작업-i4-리뷰qa에서-도출)에 있다. 요약:

- (a) 웹: 대화 생성 후 `['characters']` 접두사 무효화로 중복·중단된 GET (LOW, 보류).
- (b) `characters.ts` 목록 `ORDER BY`에 `NULLS LAST`가 없어 `characters_owner_updated_idx`를 쓰지 못함 (LOW, 세션과 같은 문제).
- (c) `/api/models`에 요청 합치기·속도 제한 없음 (LOW, `/api/health`와 같은 노출).
- (d) 메시지 엔드포인트는 I6 페이지네이션 전까지 상한 없음.
- (e) 선택적 DB 제약: `greeting_index >= 0` CHECK, 복합 FK `(id, active_leaf_id)` → `messages(session_id, id)`, 목록이 커지면 캐릭터별 부분 인덱스.
- (f) 20쌍 경쟁 테스트에 겹침 발생을 확인하는 단언 없음 (진단용, 선택).
- (g) `useUpdateSession`의 `onSettled`가 목록 무효화를 기다려, 목록이 활성이고 GET이 실패하면 대기 중인 다음 변경이 약 7초 늦게 전송될 수 있음 (데이터는 정확).
- (h) 시작 중 캐릭터가 삭제되어 404가 오면 상세 화면이 사라져 대화상자 문구가 보이지 않음 (허용).
- (i) web 번들 500 kB 청크 경고 지속.
- 다음: I5(컨텍스트 빌더, 같은 `substituteMacros` 재사용) / I6(채팅 스트리밍, 메시지 페이지네이션, `Idempotency-Key`). I5(컨텍스트 빌더)는 [기능 기록](2026-11-30-m1-context-builder.md).
