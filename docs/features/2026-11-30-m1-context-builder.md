# M1 PR5: 컨텍스트 빌더

최종 수정: 2026-11-30

## 개요

상태: 완료 (병합됨, 이슈 #11 / PR #12)

M1 대화 마일스톤의 7개 PR 중 다섯 번째(I5)다. 브랜치 `feature/m1-context-builder`, 이슈 #11 / PR #12로 병합되었다. I6(스트리밍 채팅)이 호출할 **서버 측 프롬프트 조립기**를 만든다: 고정된 캐릭터 버전·현재 캐릭터 이름·페르소나·세션의 모델 프로필 `num_ctx`·활성 경로 메시지·토큰 추정기를 받아 순서가 정해진 LLM 메시지 목록과 예산 정보를 돌려주는 순수 함수, 언어별 플랫폼 템플릿(D15), 이를 위한 읽기 전용 저장소 메서드다. HTTP 엔드포인트, UI, Nest provider, 마이그레이션, 새 의존성, 환경 변수는 없다.

관련 결정: [ADR-034](../DECISIONS.md)(컨텍스트 빌더), [ADR-029](../DECISIONS.md) 5항 갱신(Q6 = B), [ADR-022](../DECISIONS.md)(오래된 턴 제외), [ADR-032](../DECISIONS.md)(`substituteMacros` 재사용). M1 동작 결정 [D13, D14, D15](../REQUIREMENTS.md#m1-동작-결정). 설계는 [LLM·모델](../design/LLM_AND_MODELS.md#구현-현황-m1-i5-as-built), 저장소 동작은 [데이터 모델](../DATA_MODEL.md#채팅-컨텍스트-읽기-m1-i5).

## 요구사항

소유자 결정 (2026-11-30, 질문 Q1~Q7 모두 권장안):

- **Q1 = A (고정 슬롯 초과)**: 고정 슬롯(①②⑥⑦ + 고정 오버헤드)만으로 예산이 넘치면 부분 결과 없이 타입 있는 오류 `{ kind: 'context_overflow', requiredTokens, availableTokens }`를 돌려주고 LLM을 호출하지 않는다.
- **Q2 = A (첫 인사)**: 첫 인사도 일반 기록 메시지처럼 예산이 모자라면 제외된다.
- **Q3 = A (제외 단위)**: 개별 메시지 단위로 오래된 것부터 제외한다 (쌍 단위 아님).
- **Q4 = A (출력 예약)**: 출력 예약 1000 토큰, 요청 `maxTokens` 1000.
- **Q5 = A (플랫폼 템플릿)**: 에이전트가 최소·중립 ko/en/ja 템플릿 초안을 쓰고 소유자가 PR에서 문구를 검토한다. 안전 정책은 담지 않는다.
- **Q6 = B (편집기 추정)**: 캐릭터 편집기의 토큰 추정은 영구히 작성자 필드만 센다. 플랫폼·채팅 템플릿 오버헤드는 빌더가 센다. ADR-029 5항과 D14를 갱신한다.
- **Q7 = A (안내)**: 제외 안내는 I6에서 SSE `meta`로 한 번 보내는 일시 안내다. I5는 `excludedCount`와 `firstIncludedMessageId`를 반환한다.

범위 (요약):

- 입력: 고정된 버전 내용(`lang` 포함), `characters.name`(현재), 페르소나 `{ name, description }` 또는 `null`, 프로필의 `num_ctx`·`tokenizer`, 활성 경로 메시지, 최신 사용자 메시지, 토큰 추정기. 출력: 순서가 정해진 `LlmChatMessage[]`, `truncated`, `includedCount`, `excludedCount`, `firstIncludedMessageId`, `estimatedPromptTokens`, 추정 방식·토크나이저 ID·프로필 일치 여부, `numCtx`, `maxTokens`, 또는 `context_overflow` 오류.
- 배치: ① system(플랫폼 머리말 + 캐릭터 정의, 비어 있지 않은 부분만, 절대 제외하지 않음), ② system(페르소나 이름·설명, 페르소나가 없으면 없음, 절대 제외하지 않음), ④ 기록(첫 인사 포함, 오래된 것부터 제외), ⑥ system(플랫폼 후행 지시 + 캐릭터 post-history, 항상 존재), ⑦ user(최신 메시지, 절대 제외하지 않음).
- 상태 필터: `complete`와 내용이 공백이 아닌 `cancelled`만 포함, `failed`·`streaming`·`blocked`·공백뿐인 `cancelled`는 제외 (D2, D3).
- 읽기 전용 저장소 메서드 `getChatContextSource` (선택 항목으로 계획되었으나 구현).

인수 기준 AC1~AC14 요약: AC1 슬롯 순서와 ② 부재, AC2 ① 내용(머리말 + 캐릭터 정의, 언어별), AC3 ⑥ 내용, AC4 모든 텍스트의 매크로 치환, AC5 상태 필터와 개수 비포함, AC6 추정 + 예약 ≤ `num_ctx`, AC7 연속된 최신 구간과 개수·`firstIncludedMessageId`, AC8 고정 슬롯 보존, AC9 DB 쓰기 없음(읽기 전용 트랜잭션)과 빌더의 I/O 의존 없음, AC10 프로필별 `num_ctx`, AC11 휴리스틱·불일치 토크나이저의 보고와 120%, AC12 결정성, AC13 정확한 숫자와 경계(`fixed === available`), AC14 추정기 호출 횟수(고정 슬롯 4개(페르소나 없으면 3개) + 방문한 기록, 같은 메시지를 두 번 세지 않음).

범위 밖: HTTP 엔드포인트·SSE·`Idempotency-Key`·Ollama 호출(I6), 제외 안내 UI(I6), 취소·재개(I7), ③ 요약·⑤ 기억·로어북(M3 이후), 서브 예산의 코드 강제, 로깅, 활성 경로 상한(M2/M4), Ollama `prompt_eval_count` 보정.

## 구현 계획

- 보안 리뷰: 불필요 (엔드포인트·설정·의존성 변경 없음, 빌더는 프롬프트 본문을 로그에 남기지 않는다) / DB 리뷰: 필요 (새 다중 조인 읽기, `REPEATABLE READ` 읽기 전용 트랜잭션, 활성 경로 CTE 리팩터링) / QA: 불필요 (UI 없음)
- 소유: `backend-developer`(`apps/api/src/chat-context/*`, `apps/api/src/characters/character-definition-text.ts`, `packages/db/src/repositories/sessions.ts`, `packages/db/src/index.ts`), `test-engineer`(모든 테스트), `documentation-manager`(문서).
- 핵심 설계: 순수·동기·결정적 함수를 `apps/api/src/chat-context/`에 둔다 (`@lcc/core`는 타입 전용이고 포트 18개 검사가 있으며, `@lcc/shared`는 웹과 공유되고, 어댑터는 외부 경계이므로). 예산은 고정 슬롯 먼저, 남은 예산에 기록을 최신부터 거꾸로 담고 처음 안 들어가는 메시지에서 멈춘다. 상수·템플릿·읽기 경로는 [ADR-034](../DECISIONS.md).
- 탐색 단계의 조사 항목: 배치 위치, 채팅 템플릿 오버헤드(상수 vs 메시지별 계산), 비기본 프로필의 토크나이저와 여유, Ollama 템플릿의 다중 system 메시지 처리, 전체 버전·페르소나 설명 적재, 최악 CPU 비용.

## 구현 내역

변경 범위 (경로는 저장소 루트 기준):

**API (`apps/api`)**
- `src/chat-context/platform-templates.ts`(신규): `PLATFORM_TEMPLATES` (ko/en/ja × `preamble`, `personaIntro`, `postHistory`). 전문은 [LLM·모델](../design/LLM_AND_MODELS.md#플랫폼-템플릿-i5-d15).
- `src/chat-context/context-builder.ts`(신규): `buildChatContext`, 입력·출력 타입(`ChatContextInput`, `ChatContext`, `ContextOverflowError`, `ContextTokenEstimator`, `ContextHistoryMessage`, `ContextCharacterVersion`), 예산 상수 5개 (`CONTEXT_OUTPUT_RESERVE_TOKENS` 1000, `CONTEXT_MAX_TOKENS` 1000, `CONTEXT_MESSAGE_OVERHEAD_TOKENS` 8, `CONTEXT_FIXED_OVERHEAD_TOKENS` 16, `CONTEXT_UNMATCHED_ESTIMATE_PERCENT` 120). 구현 편차: 기록을 최신부터 쌓은 뒤 한 번 뒤집는다 (O(n), 출력은 계획과 동일). `TokenEstimateMethod`는 `@lcc/shared`에서 가져온다.
- `src/characters/character-definition-text.ts`: 매개변수 타입을 `CharacterDefinitionParts`로 넓혔다 (출력은 그대로). 주석을 Q6 = B에 맞게 갱신.

**DB (`packages/db`)**
- `src/repositories/sessions.ts`: `getChatContextSource(owner, id)` (`REPEATABLE READ`·`READ ONLY` 트랜잭션, 세션·캐릭터·고정 버전·페르소나 한 문장 + 활성 경로, `lang`·`example_dialogs` 읽기 시 zod 검증). 새 레코드 타입 `ChatContextVersionRecord`, `ChatContextPersonaRecord`, `ChatContextSourceRecord`. 비공개 `selectActivePath`를 `listActivePath`와 공유하고 `CYCLE` 절을 깊이 상한 + 첫 방문 방식으로 교체 (리뷰 후 수정, 아래 검증 이력). `src/index.ts` export.

**테스트**: [테스트 전략](../TESTING.md#m1-i5에서-추가된-테스트-2026-11-30)에 목록. `apps/api/test/chat-context-builder.test.ts`, `platform-templates.test.ts`, `chat-context-types.test.ts`, `character-definition-text.test.ts`, `integration/context-builder-tokenizer.int.test.ts`(캐시 게이트), `packages/db/test/integration/session-repository.int.test.ts`(`getChatContextSource` 블록, 10,000개 사슬, 순환·가지, 손상 입력, RR 스냅샷), `apps/api/test/sessions.http.test.ts`(가짜 저장소 갱신).

**문서**: `DECISIONS.md`(ADR-034, ADR-029 5항·ADR-022 영향 갱신), `REQUIREMENTS.md`(D13/D14/D15, 기능 목록), `API.md`(토큰 추정 문구, 변경 이력), `DATA_MODEL.md`(활성 경로, "채팅 컨텍스트 읽기"), `ARCHITECTURE.md`, `TESTING.md`, `design/LLM_AND_MODELS.md`(구현 현황·템플릿 전문), `PROJECT_CONTEXT.md`, `PROJECT_STATUS.md`.

### API·데이터 변경

- API: **없음** (새 엔드포인트·계약 변경 없음). 활성 경로 조회의 내부 쿼리만 바뀌었고 결과는 같다.
- 데이터: **마이그레이션 없음**, `make db-drift` 변화 없음. 새 인덱스·잠금 없음.
- 환경 변수·의존성: 신규 없음.

### 알려진 동작 메모

- **① 안정성(AC12 편차)**: 계획은 ①이 페르소나와 무관하게 바이트 단위로 같다고 했으나, 모든 머리말에 `{{user}}`가 있어 ①은 페르소나 이름에 따라 달라진다. 대화마다 페르소나가 고정이므로 한 대화 안에서는 안정적이다. 수용하고 문서화했다 (코드 주석도 정정).
- **Ollama 템플릿**: `qwen3`는 모든 system 메시지를 맨 위 블록에 합치므로 ⑥이 기록 뒤에 오지 않는다. `gemma3`, `mistral`은 미검증.
- **리터럴 특수 토큰**: 사용자 텍스트에 채팅 템플릿 구분자가 그대로 들어갈 때의 처리는 I6 보안 리뷰 대상이다.

## 검증 이력

### 1회차

| 항목 | 결과 |
|---|---|
| `make typecheck` / `make lint` | 통과 |
| `make test` | 104 파일 / 2965 테스트 통과, 건너뜀 없음 (212 s). 실제 Qwen3 토크나이저 통합 테스트가 실행됨 |
| 실제 Qwen3 토크나이저 대조 (추정 / 실제 ChatML 토큰) | ko 196 / 177, ko + 페르소나 230 / 195, en 169 / 144, ja 202 / 169, 이모지·코드 247 / 222 (추정이 항상 실제 이상). 토크나이저 로드 199 ms |
| 시간 측정 (16k 컨텍스트) | (a) 스키마 최대 ① 초과 오류 134 ms (available 15384), (b) ① 약 3000 토큰 + 2000개 10 ms (포함 690, 추정 15369), (c) 10,000개 11 ms (포함 759, 추정 15376) |
| 읽기 전용 확인 | drizzle 로거로 실제 `BEGIN`의 `read only`·`repeatable read` 확인(대조군 포함), 읽기 전용 트랜잭션의 쓰기 거부, 행 `xmin` 불변 |
| test-engineer | `Sufficient automated evidence`. 미검증: 동시 쓰기 하의 RR 읽기, Ollama `prompt_eval_count` 대조 (이후 RR 스냅샷 테스트는 풀 프록시로 추가) |
| QA | 불필요 (UI 없음) |
| 보안 리뷰 | 불필요 (엔드포인트·설정·의존성 변경 없음) |
| 코드 리뷰 | `No blocking findings`. LOW 3건: CR-1 ① 안정성 주석이 사실과 다름, CR-2 한국어 머리말 `{{char}}로서만`이 받침 있는 이름 뒤에서 비문법적, CR-3 구조적 대입성의 컴파일 타임 검사 없음 |
| DB 리뷰 | `No DB blockers`. **DB-1 MEDIUM**: 활성 경로 CTE의 `CYCLE ... USING visited`가 O(n²) (10,000개 사슬 약 5.6~9.8 s, 임시 약 1.9 GB). DB-2 LOW: `lang`을 읽을 때 검증하지 않아 템플릿 맵을 잘못 참조할 수 있음. DB-3 LOW: 손상된 `example_dialogs` 거부 테스트 없음 |

소유자 결정으로 지적을 모두 수정하기로 했다 (수정 1회).

### 2회차 (리뷰 반영)

| 항목 | 결과 |
|---|---|
| 수정 | DB-1: `selectActivePath`를 `bound`(세션 메시지 수, `MATERIALIZED`) 깊이 상한 + `first_visit`(`DISTINCT ON (id) ... ORDER BY id, depth`)로 교체, 측정: 2,000개 229 ms → 8.6 ms, 10,000개 5,602 ms / 임시 약 1.9 GB → 62 ms / 약 20 MB, 결과 md5 동일, 손상된 순환은 같은 5행. DB-2: `CharacterLangSchema.parse(version.lang)`. CR-1: 주석 정정. CR-2: ko 머리말을 `{{char}}의 입장에서만`으로 변경 (소유자가 검토하는 문구의 의도적 변경이며 테스트 완화 아님). CR-3: `chat-context-types.test.ts` 추가 |
| 테스트 갱신 | ko 문구 단언 3곳 갱신. db 통합 테스트 14개 추가: 10,000개 사슬(`listActivePath`·`getChatContextSource` 3000 ms 미만), rho 모양 순환 + 형제 가지, 손상된 `example_dialogs` 5종·`lang` 3종 거부(유효 대조군, 풀 정리), RR 스냅샷 끼워 넣기. 순환 테스트 제목만 변경 |
| `make test` | 105 파일 / 2983 테스트 통과 |
| 코드 재검토 | `No blocking findings`. LOW 1건: 테스트 단언 조이기 (적용됨, 테스트 수 변화 없음) |
| DB 재검토 | `No DB blockers`. LOW: 재귀 항이 전체 행(내용 포함)을 들고 다니고 `count(*)`가 세션의 모든 메시지를 훑음 → 후속 |
| 수정 횟수 | 1 / 5 |

## 커밋

브랜치 `feature/m1-context-builder`, 이슈 #11 / PR #12로 `develop`에 병합되었다. 해시는 문서에 적지 않는다.

## 후속 작업

전체 목록은 [프로젝트 현황의 I5 후속 작업](../PROJECT_STATUS.md#i5-후속-작업-i5-리뷰에서-도출)에 있다. 요약:

- I6: 워커 스레드 / ① 토큰 수 캐시 결정(실측 숫자와 함께), 추정치와 `prompt_eval_count` 숫자만 로깅, 새 메시지를 붙일 때 리프 재검증(스냅샷이 낡을 수 있음), 리터럴 특수 토큰 보안 리뷰, `history` 계약(루트부터, 최신 사용자 메시지·생성 중인 리프 제외)의 종단 간 테스트, `context_overflow`의 사용자용 오류 변환과 SSE `meta`로 제외 안내(Q7).
- M2/M4: 활성 경로의 키셋·최신순 제한 읽기, ID만 재귀하는 방식.
- 확인: `gemma3`, `mistral` 템플릿의 system 메시지 처리.
- 참고: 시간 상한 단언(3000 ms / 5000 ms)은 느린 환경에서 조정이 필요할 수 있다.
- 소유자: PR에서 플랫폼 템플릿 문구(ko/en/ja) 검토 (Q5).
- I6 후속은 I6a에서 처리되었다: 워커 스레드·① 캐시는 측정으로 불필요(p95 ≤ 69 ms), 로그 숫자만, 리프 재검증, 기록 계약 종단 간 테스트, 특수 토큰은 ADR-037. 상세 [M1 채팅 스트리밍 백엔드·계약](2026-11-30-m1-chat-streaming-api.md).
- 다음: I6b(웹 UI).
