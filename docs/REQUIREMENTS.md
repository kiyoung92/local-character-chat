# 요구사항

최종 수정: 2026-11-30

## 문제 정의

크랙(뤼튼) 같은 캐릭터 채팅 서비스를 외부 배포 없이 **로컬 단독 실행**으로 구현한다. 설계와 코드 품질은 프로덕션 수준이어야 한다.

## 범위

- 로컬 단독 실행, 고정 `local` 사용자 1명
- 캐릭터 여러 개 등록·선택, 캐릭터당 세션 여러 개, 세션 단위 기억
- 1:1 채팅, 스트리밍 응답(취소·재개)
- 메시지 재생성·수정·분기
- 계층형 장기 기억(요약·사실·에피소드 청크·고정 노트), 로어북
- Character Card V2/V3 가져오기·내보내기
- 아바타 이미지 업로드·생성(mflux)
- 선택형 리랭커 (런타임 토글, 기본 끄기)
- 디버그 패널(프롬프트·토큰·지연·파생 작업 상태), DLQ 운영 화면
- 안전 필터 (미성년자 관련 성적 콘텐츠 하드 블록)
- 백업/복원

## 비범위

- 계정/인증 기능 (멀티유저)
- 그룹 채팅
- 배포 (프로덕션 환경 운영)
- Ollama를 통한 이미지 생성 (v0.32.6에서 제거됨)

## 사용자 유형

- 로컬 단일 사용자 (`local`).

## 기능 목록

| 기능 | 상태 | 문서 |
|---|---|---|
| M0 기반 (모노레포, 인프라, 골격, health, 테마 토글) | 완료 | [M0 기반](features/2026-11-29-m0-foundation.md) |
| M0 보강 (Host 허용 목록, DB 제약·트리거, pool 타임아웃 등 리뷰 반영) | 완료 | [M0 보강](features/2026-11-29-m0-hardening.md) |
| GitHub 협업 설정 (이슈·PR 템플릿, SECURITY.md, 브랜치 모델) | 완료 | [기록](features/2026-11-29-github-collaboration-setup.md) |
| M1 대화 (캐릭터·페르소나 CRUD, 세션, 스트리밍, 취소·재개, 모델 선택) | 진행 중 | [LLM·모델](design/LLM_AND_MODELS.md), [PROJECT_STATUS](PROJECT_STATUS.md)의 M1 계획 |
| M1 PR1 (I1) 웹 UI 기반 (Tailwind v4, shadcn 방식 컴포넌트, TanStack Router, 홈·플레이스홀더·404) | 완료 (병합됨, 이슈 #3 / PR #4) | [기록](features/2026-11-29-m1-web-ui-foundation.md) |
| M1 PR2 (I2) 변경 요청 가드 + 페르소나 CRUD (CSRF 방어, `/api/personas`, `/settings` 페르소나 UI, soft delete) | 완료 (병합됨, 이슈 #5 / PR #6) | [기록](features/2026-11-29-m1-mutation-guard-personas.md) |
| M1 PR3 (I3) 캐릭터 CRUD + 버전 발행 + 편집기 (`/api/characters`, 토큰 추정, 홈 그리드, 편집·상세·삭제 UI) | 완료 (병합됨, 이슈 #7 / PR #8) | [기록](features/2026-11-29-m1-character-crud.md) |
| M1 PR4 (I4) 세션·모델 선택 (`/api/sessions`, `/api/models`, 새 대화 대화상자, 대화 화면, 홈 "최근 대화") | 완료 (병합됨, 이슈 #9 / PR #10) | [기록](features/2026-11-29-m1-sessions-models.md) |
| M1 PR5 (I5) 컨텍스트 빌더 (`apps/api/src/chat-context`, 플랫폼 템플릿 ko/en/ja, 예산·제외, `getChatContextSource` 읽기 경로, 활성 경로 CTE 개선) | 완료 (병합됨, 이슈 #11 / PR #12) | [기록](features/2026-11-30-m1-context-builder.md) |
| M1 PR6a (I6a) 채팅 스트리밍 백엔드·계약 (`POST /api/sessions/:id/messages`, `GET /api/generations/:id/stream`, Ollama `/api/chat` 어댑터, 마이그레이션 `0004`, 메시지 목록 페이지네이션) | 완료 (병합됨, 이슈 #13 / PR #14) | [기록](features/2026-11-30-m1-chat-streaming-api.md) |
| M1 PR6b (I6b) 채팅 스트리밍 웹 UI (입력창, 스트리밍 표시, 오류·제외 안내, 이전 메시지 더 보기, 미설치 모델 비활성화) | 검증 완료 (PR 게시 대기) | [기록](features/2026-11-30-m1-chat-streaming-web.md) |
| M2 분기 (재생성·수정·분기 전환) | 계획 | [데이터 모델](DATA_MODEL.md) |
| M3 이벤트 (outbox, Kafka, retry/DLQ, TraceWriter, 디버그 패널) | 계획 | [이벤트](design/EVENT_ARCHITECTURE.md) |
| M4 기억 (청크, 계층 요약, 사실 추출, 하이브리드 검색, GPU 스케줄러) | 계획 | [기억 시스템](design/MEMORY_SYSTEM.md) |
| M5 로어북·카드 | 계획 | [Character Card](design/CHARACTER_CARD.md) |
| M5.5 아바타 | 계획 | [이미지](design/IMAGE_GENERATION.md) |
| M6 리랭커 | 계획 | [기억 시스템](design/MEMORY_SYSTEM.md) |
| M7 마감 (안전 필터, 삭제 전파 검증, 백업, 문서화) | 계획 | [아키텍처](ARCHITECTURE.md) |

## 제약 조건 및 비기능 요구사항

- 참고/검증 환경: Apple M1 Pro, 통합 메모리 16GB, macOS. Docker Desktop 메모리 약 4GB.
- 성능 목표 (로컬): 캐시 적중 TTFT < 1초, 20~30 tok/s, 기억 검색 < 100ms (리랭커 off).
- 채팅 최우선: 백그라운드 작업은 채팅 생성 중 멈추고, 부가기능 장애가 채팅을 막지 않는다.
- 모든 비동기 작업은 재처리 가능 (outbox, 멱등 consumer, retry, DLQ).
- 요약되지 않은 턴은 잘라내지 않는다. 단, **M4(계층 요약) 전까지 한시적 예외**: 컨텍스트 초과 시 가장 오래된 턴을 프롬프트에서 제외하고 사용자에게 알린다 ([ADR-022](DECISIONS.md)).
- TypeScript 타입 안정성 규칙은 완화 금지 ([정책](design/TYPE_SAFETY.md)).
- 신뢰할 수 없는 입력(Character Card, 이미지 업로드) 방어: 크기 제한, zip slip/압축 폭탄 검사 등.
- 하드 블록 안전 정책은 끌 수 없다.
- 코드 주석·커밋 메시지는 한국어.

## M1 동작 결정

소유자가 2026-11-29에 권장안을 모두 수락한 결정이다 (D1~D16). PR마다 소유자가 확인한다.

| 번호 | 영역 | 결정 |
|---|---|---|
| D1 | 연결 끊김 | 구독자가 있는 동안 생성 계속. 구독자 0이면 유예 시간(환경 변수, 예시 30초) 후 Ollama 중단, 부분 응답은 `cancelled`로 저장 ([ADR-023](DECISIONS.md)) |
| D2 | 취소된 부분 응답 | "중단됨" 표시. 비어 있지 않으면 다음 컨텍스트에 포함. 비어 있으면 "응답이 중단되었습니다"를 표시하고 컨텍스트에서 제외 |
| D3 | 생성 실패 | 사용자 메시지는 유지하고 한국어 오류가 있는 실패 말풍선을 표시. 실패 메시지는 컨텍스트에서 제외. 재시도는 M2로 미룸 |
| D4 | 스트리밍 중 전송 | 차단: UI 비활성화, 서버는 409 `GENERATION_IN_PROGRESS` |
| D5 | 페르소나 | 선택 사항. 기본 페르소나 미리 선택. 없으면 `{{user}}`는 한국어 "사용자", 그 외 "User". **I4 구현**: 새 대화 대화상자가 기본 페르소나를 미리 선택하고("페르소나 없음" 선택 가능) 서버는 기본 페르소나를 대신 고르지 않는다 (`personaId` 생략 = 없음). 없을 때의 `{{user}}` 대체 이름은 고정된 캐릭터 버전의 `lang`이 `ko`이면 "사용자", 그 외 "User" (`macroUserName`, [ADR-032](DECISIONS.md)). 삭제된 페르소나는 "페르소나 없음"으로 표시 |
| D6 | 페르소나 고정 | 세션 생성 시점에 고정. **참고(I2)**: 고정은 세션이 어떤 페르소나를 참조하는지를 뜻한다. 페르소나 행의 이름·설명을 수정하면 그 페르소나를 쓰는 세션의 이후 턴에 반영된다 (불변 버전이 아님). **I4 구현**: 세션은 `persona_id` 참조로 고정되고 생성 후 변경할 수 없다 (`PATCH`는 `personaId`를 400으로 거부) |
| D7 | 캐릭터 저장 | 저장할 때마다 새 불변 버전 발행. `PATCH`는 버전 외 필드(예: 이름), 내용 변경은 `POST .../versions`. 기준 `version_no` 필수, 불일치 시 409. **I3 확정 (Q1a)**: `characters.name`은 버전 밖이며 이름을 바꾸면 그 캐릭터를 쓰는 모든 기존 세션의 이후 턴에 적용된다 (D6과 같은 방식). 따라서 과거 프롬프트에서 `{{char}}`가 가리킨 이름은 재현되지 않으며 이는 수용된 동작이다 ([ADR-027](DECISIONS.md)) |
| D8 | 편집기 필드 | 버전의 모든 필드(설명, 성격, 시나리오, 첫 인사, 대체 인사, 예시 대화, 시스템 프롬프트, post-history, lang). 고급 항목은 접어 둠. `creator_notes`, `source_card`, 태그, `visibility`, 아바타 제외 |
| D9 | lang | 고정 목록 ko/en/ja, 기본 ko |
| D10 | 모델 선택 | 세션 생성 시 선택 + 채팅 헤더에서 변경(다음 턴부터 적용). 전역 기본 모델 UI 없음. **I4 구현**: 새 대화 대화상자(기본은 `defaults.chat`, "(기본)" 표시, 알려진 미설치 모델은 "(미설치)"로 비활성화)와 대화 화면 헤더의 모델 선택(변경 즉시 저장, "다음 응답부터 <모델>을 사용합니다" 안내, 실패 시 되돌림). 서버는 레지스트리의 chat 프로필·`chat` 용도만 검증하고 설치 여부는 보지 않으며 Ollama가 꺼져 있어도 생성·변경이 가능하다 ([ADR-033](DECISIONS.md)) |
| D11 | 삭제 | 확인 대화상자(이름·영향받는 세션 수 표시). 소프트 삭제, 즉시 숨김, 복원 없음. 캐릭터 삭제 시 세션도 숨김. 페르소나 삭제 허용(세션은 페르소나 없음 상태). **I2 확정**: 페르소나 삭제도 soft delete(`deleted_at`, 즉시 숨김, 복원 없음, 물리 삭제는 M7 Purger)이며, 삭제 시 이 페르소나를 쓰던 세션(삭제된 세션 포함)의 `persona_id`를 같은 트랜잭션에서 비운다 ([ADR-026](DECISIONS.md)). 삭제된 페르소나는 목록에서 빠지고 수정·삭제 요청은 404. **I4 구현**: 대화 삭제는 대화 화면 헤더에서만 하며(확인 대화상자, 삭제 후 홈으로 이동) soft delete다. 삭제된 캐릭터의 대화는 목록·조회에서 숨겨진다 ([ADR-028](DECISIONS.md), [ADR-031](DECISIONS.md)) |
| D12 | 세션 제목 | 편집 가능. 비어 있으면 "<캐릭터 이름> · <생성 일시>". 목록에 마지막 메시지 미리보기. **I4 구현**: 서버는 제목(0~80자, trim, 빈 문자열이면 기본 제목)을 원문으로 저장하고 기본 제목은 클라이언트가 만든다("<캐릭터 이름> · <`Intl` ko-KR `dateStyle: medium`·`timeStyle: short`>"). 대화 화면 헤더에서 인라인 편집(Enter/저장, Esc/취소). 목록 미리보기는 서버가 원문 200자로 자르고 웹이 매크로를 치환한 뒤 120자로 줄인다 |
| D13 | 컨텍스트 초과 | 가장 오래된 턴 제외 + "오래된 대화 일부가 문맥에서 제외되었습니다" 안내 (M4까지 예외, [ADR-022](DECISIONS.md)) **I5 구현**: 빌더가 가장 오래된 메시지부터 개별로 제외하고(연속된 최신 구간, 첫 인사도 일반 기록처럼 제외 가능) `truncated`/`excludedCount`/`firstIncludedMessageId`를 반환한다. 고정 슬롯만으로 예산이 넘치면 LLM을 호출하지 않고 `context_overflow` 오류를 낸다. **Q7**: 안내는 I6에서 SSE `meta`로 한 번 전달하는 일시 안내다 (저장하지 않음) ([ADR-034](DECISIONS.md)) |
| D14 | 캐릭터 정의 3000 토큰 초과 | 경고 + 추정치 표시, 저장은 허용. **I3 확정 (Q6b)**: 추정은 서버의 실제 토크나이저(`@huggingface/tokenizers`, 기본 chat 프로필 `Qwen/Qwen3-8B`)가 계산하며, 파일이 없으면 "(대략적인 추정)"으로 표시되는 휴리스틱으로 대체한다. 세는 대상은 작성자 필드(시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화)뿐이다. ~~플랫폼 규칙·채팅 템플릿은 I5 전까지 제외한다~~ 대체됨 (2026-11-30): **I5 Q6 = B** — 편집기 추정은 영구히 작성자 필드만 센다. 플랫폼 템플릿·채팅 템플릿 오버헤드는 컨텍스트 빌더가 모델 컨텍스트 예산용으로 센다 ([ADR-029](DECISIONS.md), [ADR-034](DECISIONS.md)) |
| D15 | 플랫폼 규칙 | 언어별 최소·중립 롤플레이 템플릿을 저장소에 커밋. 덮어쓰기 UI 없음 **I5 구현**: `apps/api/src/chat-context/platform-templates.ts`에 ko/en/ja `preamble`(블록 ① 앞), `personaIntro`(블록 ②), `postHistory`(블록 ⑥)를 커밋했다. 안전 정책은 담지 않으며 문구는 소유자가 PR에서 검토한다 (Q5). 전문은 [LLM·모델](design/LLM_AND_MODELS.md#플랫폼-템플릿-i5-d15) |
| D16 | 홈 | 캐릭터 그리드 + "최근 대화" 목록. **I4 구현**: "최근 대화"는 모든 캐릭터의 최근 20개(`GET /api/sessions?limit=20`)이고 캐릭터 상세에는 그 캐릭터의 모든 대화 목록이 있다 |

### M1 I6 소유자 결정 (2026-11-30)

I6(채팅 스트리밍)의 요구사항 분석에서 나온 질문에 소유자가 모두 권장안(A)으로 답했다. 구현·검증은 I6a(백엔드·계약, 병합됨), 웹 부분(DQ2~DQ5의 UI)은 I6b(검증 완료·PR 게시 대기, [기록](features/2026-11-30-m1-chat-streaming-web.md))다. 설계 결정은 [ADR-035](DECISIONS.md), [ADR-036](DECISIONS.md), [ADR-037](DECISIONS.md).

| 번호 | 영역 | 결정 |
|---|---|---|
| D-SPLIT | PR 분할 | 두 PR로 나눈다: **I6a** = 백엔드 + 공유 계약(`feature/m1-chat-streaming-api`), **I6b** = 웹 UI. I6a는 보이는 기능이 없고(QA 불필요) I6b에서 QA를 한다. 리뷰 범위를 좁히고 QA를 안정된 API 위에서 한 번만 하기 위함 |
| DQ1 | 컨텍스트 초과 | **전송을 거부한다**: 422 `CONTEXT_OVERFLOW`, 아무것도 저장하지 않고 LLM을 호출하지 않으며 입력한 텍스트는 그대로 남고 한국어 오류("메시지나 캐릭터 설정이 이 모델에 너무 깁니다…")를 보인다 (I6a 구현) |
| DQ2 | 미설치 모델 | 세션 모델이 `/api/models`에서 `installed: false`로 알려지면 "보내기"를 비활성화하고 모델 변경 또는 `ollama pull <model>` 안내를 보인다. Ollama가 꺼져 있거나 모르면(`null`) 전송을 허용하고 실패하면 실패 말풍선이 나온다 (UI는 I6b, 서버는 전송 시 설치 여부를 검사하지 않고 생성 중 404를 `model_not_installed`로 처리, I6a 구현. [ADR-033](DECISIONS.md)의 "I6에서 정한다"가 이 결정으로 해소됨) |
| DQ3 | 메시지 목록 | 최신 50개를 보이고, 맨 위의 "이전 메시지 더 보기" 버튼이 50개씩 더 읽으며 스크롤 위치를 유지하고 `nextBefore`가 `null`이면 숨긴다 (API는 I6a 구현, UI는 I6b) |
| DQ4 | 입력 키 | 데스크톱은 Enter 전송·Shift+Enter 줄바꿈이며 IME 조합 중(`isComposing`)에는 전송하지 않는다. 터치 기기에서는 Enter가 줄바꿈이고 버튼으로 전송한다 (I6b) |
| DQ5 | 제외 안내 | D13의 정확한 문구("오래된 대화 일부가 문맥에서 제외되었습니다")를 새 응답 근처에 `role="status"` 텍스트로, **그 응답에만** 보인다. 새로고침이나 다음 전송 뒤에는 보이지 않는다 (I5 Q7과 일치. 서버는 SSE `meta`의 `context.excludedCount`로 전달, I6a 구현, UI는 I6b) |

분석가 기본값 수락: 사용자 메시지는 10,000자 이하이며 NUL·단독 서러게이트는 거부한다(저장은 원문 그대로, trim 없음). 실패한 행에는 부분 텍스트를 남긴다. 스트리밍 중에도 입력창은 편집 가능하고 전송만 막는다. I6은 연결이 끊겨도 생성을 중단하지 않는다 (I7이 유예 후 중단을 추가, [ADR-023](DECISIONS.md)). `finishReason`이 `length`이면 완료로 저장하고 짧은 안내를 보인다.

기존 결정과의 관계 (I6a 구현): **D3** 실패 시 사용자 메시지는 유지하고 실패한 조수 메시지는 `failed` + `error_code` + 부분 내용으로 저장되며 다음 컨텍스트에서 제외된다. **D4** 생성 중 전송은 409 `GENERATION_IN_PROGRESS`. **D13** 제외 안내는 SSE `meta`로 전달된다. **D1** 연결 끊김 유예는 I7 ([ADR-035](DECISIONS.md)). 인수 기준 AC1~AC21은 [기능 기록](features/2026-11-30-m1-chat-streaming-api.md), 웹 AC22~AC36은 I6b에서 검증한다.
