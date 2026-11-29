# M1 PR3: 캐릭터 CRUD + 버전 발행 + 편집기

최종 수정: 2026-11-29

## 개요

상태: 완료 (병합됨, 이슈 #7 / PR #8)

M1 대화 마일스톤의 7개 PR 중 세 번째(I3)다. 브랜치 `feature/m1-character-crud`, 이슈 #7 / PR #8로 병합되었다 (2026-11-29). 캐릭터 CRUD(`/api/characters`), 불변 버전 발행(`POST /api/characters/:id/versions`), 서버 측 토큰 추정(`POST /api/characters/token-estimate`), 웹 편집기·상세·삭제·홈 그리드를 만든다. 마이그레이션은 없다(롤백은 PR 되돌리기).

관련 결정: [ADR-027](../DECISIONS.md)(버전 발행), [ADR-028](../DECISIONS.md)(삭제된 캐릭터의 대화 숨김), [ADR-029](../DECISIONS.md)(토크나이저), [ADR-030](../DECISIONS.md)(본문 크기 제한), [ADR-011](../DECISIONS.md)(손으로 만든 폼 참고), M1 동작 결정 [D7, D8, D9, D11, D14](../REQUIREMENTS.md#m1-동작-결정). API는 [API 명세](../API.md#캐릭터-m1-i3), 스키마는 [데이터 모델](../DATA_MODEL.md#캐릭터-버전-발행-m1-i3).

## 요구사항

소유자 결정(2026-11-29):

- 이름 변경(Q1a): 이름 변경은 그 캐릭터를 쓰는 모든 기존 세션의 이후 턴에 적용된다 (D6의 페르소나와 같은 방식, 마이그레이션 없음). `characters.name`은 버전이 없는 필드이므로 `{{char}}`가 이름으로 치환되는 과거 프롬프트는 재현되지 않는다.
- 한도(Q3a): 이름 1~80자(trim), 설명 20000자, 성격·시나리오·시스템 프롬프트·첫 인사 각 10000자, 대화 기록 뒤 지시 5000자, 대체 인사 최대 20개, 예시 대화 최대 30개(각 항목 10000자).
- 토큰 추정(Q6b): 서버 측 실제 토크나이저. 세는 필드는 시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화(프롬프트 블록 ①)이며 첫 인사·대체 인사·대화 기록 뒤 지시는 제외한다.
- Q2a 저장 버튼 하나(내용이 바뀌면 `POST versions` 먼저, 그다음 이름이 바뀌면 `PATCH`), Q4a 상세 요약, Q5a 버전 이력 UI 없음, Q7a 저장하지 않은 변경 이탈 방지, Q8a 대화 시작 버튼 없음(I4), Q9a 첫 인사 선택, Q10a 삭제는 상세 페이지에서만.
- 승인(2026-11-29): `@huggingface/tokenizers` 0.2.0 정확한 버전, 본문 한도 4 MiB 코드 상수(전역), `lang`은 zod로만 검증(마이그레이션 없음), `make setup`이 `make tokenizers`를 기본 실행(`SKIP_TOKENIZERS=1`로 생략), 매니페스트는 `Qwen/Qwen3-8B`만, 인프라 테스트의 자격 증명 정규식은 `_` 구간 단위로 변경.

인수 기준 요약 (승인된 계획, AC1~AC27):

- API: 생성 201(v1, `lang` 기본 `ko`, 캐릭터 1행 + 버전 1행 + `current_version_id`, 실패 시 전부 롤백), 발행(기준 버전이 현재와 같으면 `base+1`, 아니면 409 `CONFLICT`이며 INSERT 없음, 같은 기준 20개 병렬 발행은 성공 1 + 409 19로 500 없음), `PATCH`는 이름만(버전 불변, 빈 본문·알 수 없는 키 400), `DELETE` 204 후 모든 조작 404이며 목록·대화 수에서 제외, 검증 400(경로 포함, 공백 항목, NUL), 변경 요청 가드 403/415, `prompt_hash` 결정적, 목록은 `updated_at` 내림차순 + `id` 오름차순.
- UI: 홈 그리드(로딩·오류·빈 상태·카드), 편집기(기본 필드 + 접힌 "고급"), 언어 라디오 3개, 토큰 추정 디바운스·초과 경고(저장 가능), 저장 중 `aria-disabled`/`aria-busy`와 단일 요청, 409 처리와 "최신 버전 불러오기", 필드별 서버 오류와 첫 오류 포커스, 목록 항목 추가·삭제와 포커스 관리, 삭제 대화상자(이름·대화 수), API 404 시 "캐릭터를 찾을 수 없습니다", 375px 가로 스크롤 없음, 접근성(axe), 콘솔 오류 0.

범위 밖: 세션·대화 시작·인사 선택(I4), 컨텍스트 빌더(I5), 검색 `?q=`(M5), 카드 가져오기·내보내기·로어북·`creator_notes`·`source_card`·태그·`visibility`(M5), 아바타, 버전 이력 조회·되돌리기, 복원·물리 삭제(M7), 트리거 변경, `Idempotency-Key`(I6).

## 구현 계획

- 보안 리뷰: 필요 / DB 리뷰: 필요 / QA: 필요
- 소유: `backend-developer`(`packages/shared`, `packages/core`, `packages/db`, `packages/adapters`, `apps/api`, `Makefile`, `.env.example`, `pnpm-lock.yaml`), `frontend-developer`(`apps/web/src`), `test-engineer`(모든 테스트).
- 소유자 승인 항목은 위 "요구사항"에 적었다. 마이그레이션 없음, 새 운영 의존성은 `@huggingface/tokenizers` 하나.
- 핵심 설계: 생성은 한 트랜잭션, 발행은 `characters` 행 `FOR NO KEY UPDATE` 잠금 + 별도 문장의 버전 번호 조회, 삭제된 캐릭터의 대화는 `characters.deleted_at` 조인으로 숨김, 토크나이저는 설치 시점에 고정된 파일을 내려받아 런타임에는 로컬 파일만 사용.

## 구현 내역

변경 범위 (경로는 저장소 루트 기준):

**공유 계약 (`packages/shared`)**
- `src/characters.ts`(신규): 상수(`CHARACTER_NAME_MAX_LENGTH` 80, `CHARACTER_DESCRIPTION_MAX_LENGTH` 20000, `CHARACTER_TEXT_MAX_LENGTH` 10000, `CHARACTER_POST_HISTORY_MAX_LENGTH` 5000, 대체 인사 20개, 예시 대화 30개, 목록 항목 10000자, `CHARACTER_DEFINITION_TOKEN_BUDGET` 3000, `CHARACTER_DESCRIPTION_PREVIEW_LENGTH` 200), `CreateCharacterRequestSchema`, `UpdateCharacterRequestSchema`(이름만, 최소 1개 필드), `PublishCharacterVersionRequestSchema`(`baseVersionNo` + 내용 8개 필드 + `lang` 모두 필수), `CharacterTokenEstimateRequestSchema`, 응답 스키마(`CharacterSchema`, `CharacterVersionSchema`, `CharacterSummarySchema`, `CharacterListResponseSchema`, `CharacterTokenEstimateSchema`).
- `src/enums.ts`: `CHARACTER_LANGS`(`ko`/`en`/`ja`), `TOKEN_ESTIMATE_METHODS`(`tokenizer`/`heuristic`). `lang`에는 DB CHECK가 없다([ADR-027](../DECISIONS.md)).
- `src/internal/text-rules.ts`(신규, index에서 export하지 않음): NUL과 단독 서러게이트(`isWellFormed`) 거부 규칙. `src/personas.ts`는 NUL 검사만 가져다 쓴다(동작 변화 없음, 페르소나 스키마는 여전히 NUL만 거부).
- `src/config/models.schema.ts`: 주석만.

**코어 (`packages/core`)**: `src/ports/tokenizer.ts`에 `TokenCounter`(`modelId`, `count(text)`)를 분리하고 `Tokenizer`가 이를 확장한다.

**DB (`packages/db`)**
- `src/repositories/characters.ts`(신규): `createCharacterRepository(db)`의 `list`/`get`/`create`/`rename`/`publishVersion`/`remove`. 상세는 [ADR-027](../DECISIONS.md), [데이터 모델](../DATA_MODEL.md#캐릭터-버전-발행-m1-i3).
- `src/repositories/prompt-hash.ts`(신규): `computePromptHash`/`PROMPT_HASH_VERSION`.
- `src/schema/characters.ts`: `characterVersions.lang`에 `.$type<CharacterLang>()`(타입만, `make db-drift` 영향 없음)과 주석. `src/index.ts` export.

**어댑터 (`packages/adapters`)**
- `src/tokenizer/{manifest,hf-tokenizers-bridge,hf-token-counter,heuristic-token-counter,token-estimator,download-tokenizers}.ts`(신규), `src/cli/fetch-tokenizers.ts`(신규, 스크립트 `tokenizers`), `src/config/env.ts`(`TOKENIZER_CACHE_DIR`, `parseTokenizerEnv`의 선택적 `HF_TOKEN`), `src/index.ts`, `package.json`/`pnpm-lock.yaml`(`@huggingface/tokenizers` 0.2.0).

**API (`apps/api`)**
- `src/characters/{characters.module,characters.service,characters.controller,character-definition-text}.ts`(신규), `src/tokenizer/token-estimator.module.ts`(신규, `TOKEN_ESTIMATOR`), `src/app.module.ts`.
- `src/app.factory.ts`: `API_BODY_LIMIT_BYTES`(4 MiB)와 `createApiFastifyAdapter()`. `src/common/api-exception.filter.ts`: 5xx 로그를 `internalErrorLog`로 한정(아래 "로그 위생").
- 엔드포인트: `GET`/`POST /api/characters`, `GET`/`PATCH`/`DELETE /api/characters/:id`, `POST /api/characters/:id/versions`, `POST /api/characters/token-estimate`. 자세한 내용은 [API 명세](../API.md#캐릭터-m1-i3).

**웹 (`apps/web/src`)**
- `api/characters.ts`(신규): 쿼리 키 `['characters']`, `['characters', id]`와 쿼리·뮤테이션 훅, `fetchTokenEstimate(req, signal)`.
- `lib/field-errors.ts`: 전체 경로 매핑(`pathErrorsFromZod`/`pathErrorsFromApi`) 추가(기존 API 유지). `router.ts`: `HistoryState`에 `flash?` 확장.
- `features/home/{HomePage,CharacterGrid}.tsx`: `/`가 `GET /api/characters`를 호출하는 캐릭터 그리드. "최근 대화"는 그대로.
- `features/characters/{CharacterNewPage,CharacterEditPage,CharacterDetailPage,DeleteCharacterDialog,CharacterNotFound,CharacterLoadError}.tsx`, `{messages,labels,useFlashMessage}.ts`, `editor/{CharacterEditor,ListFieldEditor,LangField,TokenEstimatePanel,UnsavedChangesGuard}.tsx`, `editor/{form-state,useTokenEstimate}.ts`. 새 의존성 없이 손으로 만든 폼([ADR-011](../DECISIONS.md)에서 언급한 react-hook-form은 도입하지 않았다).
- `components/ConfirmDialog.tsx`: 요청 중 버튼에 `disabled` 대신 `aria-disabled` + 클릭 가드를 써서 포커스를 유지한다(1회차 코드 리뷰 LOW 반영). `styles.css`: 오류 문구용 토큰 `--destructive-text`(라이트 `#8f1717`, 다크 `#ffa3a3`, 유틸리티 `text-destructive-text`) 추가(QA D1 반영, `--destructive`는 버튼 배경용).
- 동작 요약: 편집 저장은 내용이 바뀌었으면 `POST versions`(마운트 시점에 고정한 `baseVersionNo`), 409면 중단하고 입력을 유지, 이어서 이름이 바뀌었으면 `PATCH`. 발행 후 `PATCH`가 실패하면 기준 버전을 앞으로 옮겨 재시도는 `PATCH`만 한다. 성공하면 상세로 이동하며 `flash`("저장했습니다")를 한 번만 보여 주고 이력에서 지운다. 토큰 추정은 300 ms 디바운스, 이전 요청 취소, 캐시 없음, 대상 필드가 비면 요청 없이 0, 지역 스키마 위반이면 요청 생략. 모든 내용은 텍스트로만 렌더링한다.

**토크나이저 (설정과 동작)**
- 매니페스트: `Qwen/Qwen3-8B`, 리비전 `b968826d9c46dd6066d109eabc6255188de91218`, `tokenizer.json`(sha256 `aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4`, 11,422,654 B, 최대 16 MiB), `tokenizer_config.json`(sha256 `d5d09f07b48c3086c508b30d1c9114bd1189145b74e982a265350c923acd8101`, 9,732 B, 최대 256 KiB). 저장 위치 `<TOKENIZER_CACHE_DIR>/Qwen__Qwen3-8B/<revision>/`. gated 항목은 매니페스트에 없다.
- `make tokenizers`가 기본 chat 프로필의 토크나이저를 내려받고(`--all`은 매니페스트 전체), `make setup`이 `pnpm build` 뒤에 이를 실행한다(`SKIP_TOKENIZERS=1`이면 생략). `TOKENIZER_CACHE_DIR` 기본값은 `./.cache/tokenizers`(`.cache/`는 gitignore). `HF_TOKEN`은 gated 모델에만 필요하고(현재 없음) `ServerEnv`에 들어가지 않으며 `.env.example`에는 주석으로만 있다.
- api는 부팅 시 한 번 로드하고(크기 상한 → sha256 → JSON 파싱 → zod 느슨한 검사 → 생성 → 시험 인코딩) 요청마다 파일을 읽지 않는다. 파일이 없거나 검증에 실패하면 휴리스틱(ASCII 코드 포인트 0.25, 그 외 1, 올림)으로 대체하고 `warn`을 한 번 남긴다. 응답의 `method`가 `heuristic`이면 UI는 "(대략적인 추정)"으로 표시한다. 런타임 네트워크 호출은 없다.
- 추정은 슬롯 ①의 필드만 센다: `[systemPrompt, description, personality, scenario, ...exampleDialogs]`에서 빈 값을 빼고 `\n\n`으로 이은 텍스트. `{{char}}`/`{{user}}`는 치환하지 않고 그대로 센다. **플랫폼 규칙과 채팅 템플릿은 I5 컨텍스트 빌더 전까지 포함하지 않으므로 실제 프롬프트보다 적게 센다.** 예산은 `CHARACTER_DEFINITION_TOKEN_BUDGET`(3000)이며 초과해도 저장할 수 있다(D14).
- 측정(검증 환경): 로드 약 0.2초(186~210 ms), 최악 입력(약 35만 자) 카운트 약 0.1~0.17초(HTTP 포함 173 ms), RSS 약 350 MB.

**본문 크기 제한**: 전역 4 MiB(`API_BODY_LIMIT_BYTES`), 초과 시 413 `PAYLOAD_TOO_LARGE`("Request body is too large"). 최악 계산은 [ADR-030](../DECISIONS.md).

**로그 위생**: `internalErrorLog`는 5xx 로그에 `{ errName, pgCode?, constraint?, stack(프레임만) }`만 남긴다. 스택 머리부는 위치로 잘라 내고 엄격한 V8 프레임 형식의 줄만 남기며, 메시지와 `cause`는 로그에 넣지 않는다 (`DrizzleQueryError` 메시지에는 SQL 바인딩 파라미터(사용자 입력)가 포함될 수 있음). I2 후속 "예외 필터 DB 에러 로그"를 해소한다.

**기타**: `.gitignore`에 `/.vitest/`(리포트의 로컬 절대 경로가 커밋되는 것 방지, 1회차 MEDIUM 반영).

**테스트 (`test-engineer`)**: 새 파일 17개, 기존 파일 갱신(기존 71개 → 88개). 목록은 [테스트 전략](../TESTING.md#m1-i3에서-추가된-테스트-2026-11-29).

**문서**: `API.md`("캐릭터 (M1 I3)" 절과 `PATCH` 설명 수정), `DATA_MODEL.md`, `DECISIONS.md`(ADR-027~030), `REQUIREMENTS.md`(D7, D14 보충), `PROJECT_STATUS.md`, `PROJECT_CONTEXT.md`, `TESTING.md`, `ARCHITECTURE.md`, `design/LLM_AND_MODELS.md`, `design/RUNBOOK.md`.

## 검증 이력

### 1회차

| 항목 | 결과 |
|---|---|
| `make test` | 88 파일 / 2303 테스트 통과 (typecheck, lint 포함) |
| `make db-drift` / web build | 통과 |
| 토크나이저 일치 | Python `tokenizers`와 비교한 13개 입력 13/13 일치 |
| 브라우저 QA | 21/22 통과. **D1 (MEDIUM)**: 다크 모드 오류 문구 대비 3.07:1 (기준 미달) |
| 코드 리뷰 | `No blocking findings`. MEDIUM: `.vitest/` 산출물에 로컬 절대 경로, LOW: 스택 필터, `ConfirmDialog` 요청 중 `disabled`로 포커스 상실, 자격 증명 정규식의 복수형 키, 동기 토큰 추정 CPU, 플래시 재생·삭제 안내 가드 |
| 보안 리뷰 | `No security blockers`. MEDIUM: `.vitest/`, LOW: 스택 필터 |
| DB 리뷰 | `No DB blockers`. LOW: 발행 잠금 `FOR UPDATE` → `FOR NO KEY UPDATE`, 복합 FK, 버전 누적, 목록 페이지네이션 |

### 2회차

| 항목 | 결과 |
|---|---|
| 수정 | 범위 안의 지적 전부: `.vitest/` gitignore, 5xx 로그 필터 강화(`internalErrorLog`), `ConfirmDialog` `aria-disabled` + 클릭 가드, 자격 증명 정규식 정리, 플래시 1회 소비·이력에서 제거, 발행 잠금 `FOR NO KEY UPDATE`, 오류 문구 토큰 `--destructive-text`(D1) |
| `make test` | 88 파일 / 2337 테스트 통과 |
| `make db-drift` / web build | 통과 |
| 브라우저 QA 회귀 | Ready for acceptance. axe 위반 0건(라이트·다크, 모든 오류 표면), 오류 문구 대비 라이트 7.65:1 이상 / 다크 8.37:1 이상, 대화상자 포커스 확인, 플래시 확인. 375px은 이 회차에서 500px까지만 부분 확인 |
| 코드 재검토 | `No blocking findings`. LOW: 잠금 모드 테스트 연결 (보강 중, 아래 표) |
| 보안 재검토 | `No security blockers` (지적 없음) |
| DB 재검토 | `No DB blockers`. LOW: 오래된 헤더 주석(수정 완료), 실패 시 테스트 풀 정리(보강 중) |

### 3회차 (보강 진행)

| 항목 | 상태 | 결과 |
|---|---|---|
| 잠금 모드 테스트 보강 | 완료: `publishVersion`이 실제로 `FOR NO KEY UPDATE`를 쓰는지 SQL 텍스트로 확인하고, 발행이 잠금을 쥔 채 멈춘 동안에도 `chat_sessions` INSERT가 막히지 않음을 확인하는 테스트 추가. 잠금 대기 테스트는 실패해도 `ROLLBACK` 후 연결을 반환하도록 정리 (저장소 통합 테스트 45건 통과) |
| 최종 `make test` | 88 파일 / 2339 테스트 통과 (typecheck, lint 포함), `make db-drift`·web build 통과 |

## 커밋

브랜치 `feature/m1-character-crud`, 이슈 #7 / PR #8로 병합됨 (2026-11-29). 해시는 문서에 적지 않는다.

## 후속 작업

- ~~커밋 후 이슈·PR 게시(소유자 요청 시).~~ 완료 (이슈 #7 / PR #8). 로컬에서는 `make tokenizers`(또는 `make setup`)로 토크나이저 파일을 받아야 정확한 추정이 나온다.
- 후속 항목 전체는 [프로젝트 현황의 I3 후속 작업](../PROJECT_STATUS.md#i3-후속-작업-i3-리뷰qa에서-도출)에 정리했다. 요약: ~~I4는 모든 세션 목록·집계에서 `characters.deleted_at` 조인과 세션 생성 시 캐릭터 `FOR SHARE`(잠금 아래에서 `current_version_id` 읽기)가 필요하다.~~ **I4에서 해소됨** ([기능 기록](2026-11-29-m1-sessions-models.md)). 삭제 대화상자의 "대화 N개"(N>0) 문구도 I4 QA에서 브라우저로 확인되었다. 토큰 추정은 동기 CPU이므로 스트리밍과 한 프로세스에서 돌 때 워커 스레드를 검토한다(I5/I6).
