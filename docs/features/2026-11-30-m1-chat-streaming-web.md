# M1 PR6b: 채팅 스트리밍 웹 UI

최종 수정: 2026-11-30

## 개요

상태: 검증 완료 (PR 게시 대기)

M1 대화 마일스톤의 I6을 둘로 나눈 **뒤쪽(I6b)**이다 (소유자 결정 D-SPLIT). 브랜치 `feature/m1-chat-streaming-web`. 앞쪽인 I6a(백엔드·공유 계약)는 병합되었다 (이슈 #13 / PR #14, [기록](2026-11-30-m1-chat-streaming-api.md)). I6b는 그 계약 위에 **웹 채팅 화면**을 얹는다: 입력창, 스트리밍 표시, D13 제외 안내, 실패·취소·차단 렌더링, 409/422/404 처리, 새로고침 뒤 재연결, 이전 메시지 더 보기, 미설치 모델 보내기 비활성화. 이슈·PR 번호는 아직 없다 (게시는 소유자가 요청할 때). 해시는 문서에 적지 않는다.

관련 결정: [ADR-035](../DECISIONS.md)(생성 수명주기), [ADR-036](../DECISIONS.md)(멱등 키), [ADR-023](../DECISIONS.md)(연결 끊김, I7). 계약은 [API 명세](../API.md#post-apisessionsidmessages), 흐름은 [아키텍처](../ARCHITECTURE.md#웹-채팅-클라이언트-m1-i6b), 테스트는 [테스트 전략](../TESTING.md#m1-i6b에서-추가된-테스트-2026-11-30).

## 요구사항

### 소유자 결정 (2026-11-30, 모두 권장안, 웹에 적용된 모습)

- **DQ2 = A**: `/api/models`에서 세션 모델이 `installed === false`이면 "보내기"를 `aria-disabled`로 막고 모델 변경 또는 `ollama pull <model>` 안내(`modelNotInstalledSendHint(model)`)를 보인다. `installed`가 `null`이거나 모델 조회가 실패하면 전송을 허용한다 (기존 `OLLAMA_DOWN_WARNING`은 ModelPicker에 그대로).
- **DQ3 = A**: 최신 50개 + 맨 위 "이전 메시지 더 보기" 버튼(50개씩, 스크롤 위치 유지). `nextBefore`가 `null`이면 버튼이 사라지고, 한 번이라도 더 읽은 뒤에는 정적 문구 "대화의 처음입니다"가 보인다.
- **DQ4 = A**: 데스크톱은 Enter 전송, Shift+Enter 줄바꿈, IME 조합 중(`isComposing`, `keyCode 229`)에는 전송하지 않는다. 터치 기기(`(pointer: coarse)`)는 Enter가 줄바꿈이고 버튼으로 전송한다.
- **DQ5 = A**: D13 정확한 문구("오래된 대화 일부가 문맥에서 제외되었습니다")를 해당 조수 말풍선 안에 `role="status"`로, **이 탭에서 보낸 그 응답에만** 보인다. 다음 전송이나 새로고침 뒤에는 보이지 않는다.
- 분석가 기본값 수락 (I6a 기록과 같음): 메시지 10,000자 이하 + NUL·단독 서러게이트 거부, 실패 행에 부분 텍스트 유지, 스트리밍 중 입력창은 편집 가능하고 전송만 차단, I6은 연결이 끊겨도 중단하지 않음, `finishReason: length`는 완료로 저장하고 짧은 안내.

### 범위

- 입력창이 `SENDING_UNSUPPORTED_NOTE`를 대체한다 (레이블 "메시지" 텍스트 영역 + "보내기" 버튼).
- 메시지마다 `Idempotency-Key`, fetch 스트리밍 SSE 파서, 새로고침 뒤 진행 중 응답에 붙기, 이전 메시지 더 보기, 바닥에 있을 때만 자동 스크롤, 상태별 렌더링(`assertNever`), 접근성.
- 공유 스키마 조이기: `SessionMessageSchema.finishReason`/`errorCode`, `SessionMessageListResponseSchema.nextBefore`의 `.nullable().default(null)`을 `.nullable()`로 (I6a 코드 리뷰 CR-2의 필수 후속).

### 범위 밖

- I7: 취소 엔드포인트·중지 버튼, `cancelled` 발생, `Last-Event-ID` 재개, 연결 끊김 유예. 웹은 `cancelled`/`blocked`를 렌더링만 한다 (서버는 아직 보내지 않음).
- M2 재시도·재생성·수정·분기, M3 이후 디버그 패널, 마크다운 렌더링, 아바타.

### 인수 기준

I6 요구사항 분석의 웹 AC22~AC36 (입력창 AC22, 한 번만 전송·키 규칙 AC23, 전송 직후·진행 AC24, 스트리밍 중 보내기 비활성 AC25, D13 안내 AC26, 완료 AC27, 실패 AC28, 409/422/404 AC29, 새로고침 재연결 AC30, 페이지 더 보기 AC31, 자동 스크롤 AC32, 미설치 모델 AC33, 키 AC34, 상태 렌더링 AC35, 375/1280px·키보드·axe·콘솔 AC36).

## 구현 계획

- 보안 리뷰: 불필요 (웹 + 공유 응답 스키마 조이기뿐, 엔드포인트·DB·설정 변경 없음) / DB 리뷰: 불필요 / QA: 필요 (실행함).
- 소유: `frontend-developer`(웹, 공유 스키마 조이기), `test-engineer`(테스트), `qa-engineer`(브라우저 QA), `documentation-manager`(문서).
- 새 의존성 없음. SSE는 `EventSource`가 아니라 **fetch 스트리밍 + 직접 작성한 파서**를 쓴다 (요청 헤더·`AbortSignal`·zod 검증을 모두 제어하기 위함).

## 구현 내역

### 변경 범위 (경로는 저장소 루트 기준)

- **공유**: `packages/shared/src/sessions.ts` (CR-2 조이기: `.nullable()`, 기본값 없음).
- **API 클라이언트** (`apps/web/src/api`): `client.ts`(`SendOptions.headers`, `openEventStream`), `sse.ts`(신규, `parseSseStream`), `chat.ts`(신규, `sendMessage`·`openGenerationStream`·경로 헬퍼), `sessions.ts`(`fetchSessionMessages(id, {before?, limit?}, signal?)`, `useSessionMessagesQuery`가 `useInfiniteQuery`).
- **화면** (`apps/web/src/features/sessions`): `SessionPage.tsx`(`<ChatPanel key={session.id}>`), `messages.ts`(`SENDING_UNSUPPORTED_NOTE` 삭제, 문구 추가), `chat/ChatPanel.tsx`, `chat/useChatController.ts`, `chat/Composer.tsx`, `chat/composer-keys.ts`, `chat/MessageList.tsx`(`LoadError` 포함), `chat/MessageBubble.tsx` (모두 신규).

### UI 구조

```mermaid
flowchart TD
  SP[SessionPage] --> CP[ChatPanel]
  CP --> ML[MessageList: 이전 메시지 더 보기, 스크롤 앵커, 자동 스크롤]
  ML --> MB[MessageBubble: 상태별 렌더링, D13 안내, 길이 안내]
  CP --> CO[Composer: 텍스트 영역, 보내기, 오류]
  CP --> LR[polite 라이브 영역]
  CP --- UC[useChatController: 전송, 스트림, 붙기]
  UC --> API[api/chat.ts + api/sse.ts]
```

- 메시지 목록의 접근 이름은 "메시지 목록"이다 (입력창 레이블 "메시지"와 겹치지 않게 변경). 각 `<li>`는 `data-message-id`, `data-status`, 스트리밍 중 `aria-busy="true"`, `tabIndex={-1}`을 가진다.
- 보내기 버튼은 `disabled`가 아니라 `aria-disabled`/`aria-busy`/`aria-describedby`를 쓴다. 이유 문구: "메시지를 입력하세요."(sr-only), "응답이 끝날 때까지 기다려 주세요.", 미설치 모델 안내. 오류는 `role="alert"`이며 텍스트 영역과 `aria-describedby`·`aria-invalid`로 연결된다.
- 한국어 문구는 `messages.ts`에 모여 있다. 실패 말풍선은 `generationErrorMessage(errorCode ?? 'internal', model)`를 쓰고 부분 텍스트를 함께 보인다.

### 상태 기계 요약 (`useChatController`)

- **파생 값**: `sending`(POST 진행, ref 가드로 동시에 하나), `generating`(`!leafGivenUp && (liveRunning || (leafStreaming && !leafSettledHere))`), `blockReason`(우선순위: 미설치 모델 → 생성 중 → 빈 입력).
- **`send()`**: 클라이언트 검증(`SendMessageRequestSchema`) → 키 규칙 → POST. 성공 시 키 삭제, 입력이 보낸 문구와 같을 때만 비움, 합성 사용자·조수 말풍선(`pendingUser`)을 목록 갱신 전까지 보이고 스트림을 시작. 실패 시 입력은 항상 유지.
- **멱등 키 규칙**: 키는 `crypto.getRandomValues`로 만든 32자 16진수다 (보안 컨텍스트가 아닌 LAN 출처에서도 동작, 서버 패턴과 일치). 내용이 같고 **네트워크 오류·5xx(503 포함)**였으면 같은 키를 재사용한다. 2xx, 그 밖의 4xx, 내용 변경이면 새 키를 쓴다.
- **오류 처리**: 404 → 홈으로 이동(플래시), 409 `GENERATION_IN_PROGRESS` → D4 문구 + 목록 새로 읽기(진행 중 응답에 붙음), 그 밖의 409 → 서버 메시지, 422 → 서버 메시지, 400 → `content` 상세.
- **스트림 실행**: 한 번에 하나(`runId` + `AbortController`). `meta`가 오면 텍스트를 `''`로 되돌려 재연결이 안전하다. `token`은 덧붙임. `done`/`error`/`cancelled`/`blocked`는 종료 이벤트: 완료 id 기록, 종료 상태 덮어쓰기, polite 안내 한 번, 메시지·세션 목록 새로 읽기. 중단(언마운트·StrictMode 재마운트)은 조용하고 서버 생성을 취소하지 않는다.
- **붙기(attach)**: 새로고침 뒤 목록의 최신 리프가 `streaming`이고 활성 스트림이 없으면 `startedHere=false`로 붙는다 (재생은 offset 0부터). 목록을 새로 읽을 때마다 다시 확인한다.
- **포기 정책 (give-up)**: 스트림 유실(HTTP 404/429/503, 네트워크 끊김, 스키마 오류, 종료 이벤트 없이 끝남)은 조수 id마다 실패로 센다. **2회 실패하면 붙기를 멈추고** 리프가 아직 `streaming`이면 `STREAM_LOST_MESSAGE`(`role="alert"`)를 보인다. 포기 뒤에는 전송을 다시 허용한다 (서버가 아직 생성 중이면 409가 오고, 409는 실패 카운터를 리셋해 다시 붙는다).
- **렌더 병합**: 서버 목록이 우선이고 `streaming` 행만 실시간 텍스트·종료 상태로 덮어쓴다. D13 안내는 `startedHere && excludedCount > 0`일 때 `live.assistantMessageId`의 말풍선에만 나온다.

### 접근성 동작

- 토큰마다 낭독하지 않는다. 조수 말풍선은 `aria-busy`이고, 종료 시 polite 영역에 "응답이 완료되었습니다" 또는 "응답을 만들지 못했습니다"가 **한 번** 나온다. 스트림 시작 때 영역을 먼저 비워서 같은 문구가 연속으로 오더라도 다시 낭독된다 (QA F1).
- 409 `GENERATION_IN_PROGRESS` 경고와 `aria-invalid`는 종료 이벤트, 포기, 또는 409 뒤 목록에 스트리밍 리프가 없을 때 지워진다. 다른 오류(예: 422)는 지우지 않는다.
- 이전 메시지 더 보기 버튼이 마지막 페이지에서 사라질 때 포커스를 새로 읽은 가장 오래된 `<li>`로 옮긴다 (QA F2). 아직 페이지가 남아 있으면 버튼이 포커스를 유지하고, 버튼에 포커스가 없었으면 훔치지 않는다.
- 전체 목록 새로 읽기가 진행 중이면 "이전 메시지 더 보기"는 `aria-disabled`이고 클릭을 무시한다.
- 언마운트 중 POST: 컴포넌트 수명 `AbortController`로 POST가 끝난 뒤 스트림을 열거나 홈으로 이동하지 않는다.
- 레이아웃: `min-w-0`, `[overflow-wrap:anywhere]`, 줄바꿈되는 입력창 행, 하단 고정 폼.

### 관례: 폐기된 `keyCode`는 `Reflect.get`으로 읽는다

`@typescript-eslint/no-deprecated`가 `event.keyCode`를 금지하지만 Safari IME 확정 Enter를 걸러내려면 `keyCode === 229` 검사가 필요하다. `Composer.tsx`는 `Reflect.get(nativeEvent, 'keyCode')`로 읽고 `composer-keys.ts`의 `legacyKeyCode(value)`가 숫자만 통과시킨다 (숫자가 아니면 0). 억제 주석도 `as`도 아니다. **코드 리뷰가 허용한 방식이며, 이후 폐기된 속성이 필요할 때도 이 패턴을 쓴다.**

### API·데이터 변경

- 새 엔드포인트·마이그레이션·환경 변수·의존성 없음.
- 공유 응답 스키마: `finishReason`, `errorCode`, `nextBefore`가 **필수(nullable, 기본값 없음)**가 되었다. 서버는 이미 항상 보내므로 와이어 형식은 변하지 않는다. 필드가 빠진 응답은 이제 웹에서 스키마 오류다 ([API 명세](../API.md#get-apisessionsidmessages)).

## 검증 이력

### 1회차

| 항목 | 결과 |
|---|---|
| 프런트엔드 직후 | typecheck·lint·web build 통과. 기존 웹 테스트 26개가 의도된 깨짐 (CR-2 조이기, 입력창 도입, 목록 이름 변경) |
| test-engineer | `Sufficient automated evidence`. `make test` **130 파일 / 3686 테스트** 통과 (300.8 s, 이전 123 / 3494). 웹 28 파일 / 794 테스트. 변이 13개 모두 검출. 프로덕션 결함 없음 |
| QA | `PASS`. 지적 **F1 LOW**(409 → 붙기 → 완료 시 같은 안내 문구가 다시 낭독되지 않음, 낡은 D4 경고), **F2 MEDIUM**(마지막 페이지에서 버튼이 사라지면 포커스가 `body`로 떨어짐) |
| 코드 리뷰 | `No blocking findings`. **CR-1 MEDIUM** 이전 메시지 더 보기와 새로 읽기 경쟁(TanStack `cancelRefetch` 기본값 때문에 진행 중인 더 보기가 조용히 취소되고 앵커가 남아 자동 스크롤이 멈춤), **CR-2 MEDIUM**(= F1), **CR-3 MEDIUM**(= F2), **CR-4 LOW** POST 중 언마운트 시 SSE 누수·홈 이동, **CR-5 LOW** POST 응답 전에 붙은 스트림의 토큰·종료 상태 유실, **CR-6 LOW** 포기 정책 불일치(메타 도착 여부에 따라 전송 차단이 달라짐), **CR-7 LOW** 위 항목의 회귀 테스트 부재. `Reflect.get` keyCode 우회는 허용 |
| 보안·DB 리뷰 | 불필요 (웹 + 공유 응답 스키마 조이기, 엔드포인트·DB·설정 변경 없음) |

결정: 지적을 모두 수정 사이클 1회(최대 5회 중 1회)에서 고치기로 했다.

수정 (frontend-developer): CR-1 새로 읽기 중 더 보기를 막고(`fetchNextPage({ cancelRefetch: false })`, `loadOlderBlocked`) 다음 페이지 요청이 끝나면 앵커를 항상 지움. CR-2 스트림 시작 때 안내 비우기, 종료·포기·409 뒤 새로 읽기에서 `GENERATION_IN_PROGRESS` 경고 지우기. CR-3 가장 오래된 새 `<li>`로 포커스 이동, `<li tabIndex={-1}>`, 정적 "대화의 처음입니다". CR-4 수명 `AbortController`. CR-5 같은 조수 id의 `runId` 재사용과 함수형 `setLive`. CR-6 `generating = !leafGivenUp && ...`, 409가 실패 카운터 리셋. `legacyKeyCode`를 `composer-keys.ts`로 이동.

### 2회차 (수정 반영)

| 항목 | 결과 |
|---|---|
| `pnpm build` / `pnpm typecheck` / `pnpm lint` (`--max-warnings 0`) | 통과 |
| 웹 vitest | 29 파일 / 827 테스트 통과 (이전 28 / 794) |
| `make test` | **131 파일 / 3719 테스트 통과**, 297 s, 실패·건너뜀 없음 (1회차 130 / 3686 대비 +1 파일, +33 테스트) |
| test-engineer | `Sufficient automated evidence` (CR-1~CR-7). 신규 `chat-round1.test.tsx` 25개 + `composer-keys.test.ts` 8개. 변이 검사: 수정을 하나씩 되돌려 모두 검출 (두 건은 관찰 가능한 효과가 없는 방어 코드라 미검출: `loadOlder`의 `isFetching` 가드(버튼 가드 뒤), CR-5의 `runId` 재사용) |
| QA 재확인 | `PASS`. F1·F2 수정 확인, 더 보기 가드 동작, S1·S9 회귀 정상, axe 위반 0 (라이트·다크, 스트리밍 중과 "대화의 처음입니다" 상태 포함). 콘솔은 연속 캡처가 아님 |
| 코드 재검토 | `No blocking findings`. 선택 LOW 2건은 후속으로 남김 (아래) |
| 보안·DB 리뷰 | 불필요 |
| 수정 횟수 | 1 / 5 |

### QA 수치 (실제 Ollama, 개발 서버 프록시 경유)

- 스트리밍 중간 상태를 2개 이상 관찰했다 (AC24).
- **`prompt_eval_count`는 캐시된 토큰을 포함한다.** `prompt_eval_count` ÷ 추정치 비율은 **0.88~0.99**로, 추정치가 실제보다 1~12% 많다 (안전한 쪽). I6a의 "미검증" 항목이 이것으로 해소되었다.
- 긴 프롬프트(약 14.7k 토큰)에서 첫 토큰까지 `firstTokenMs` **약 101 s**로 기본 `GENERATION_START_TIMEOUT_MS`(120 s)에 근접했다. 운영 메모는 아래 후속 작업.

### 확인하지 못한 것 (QA·자동 테스트 공백)

- 실제 IME 조합(한글 입력기) 중 Enter, 실제 터치 기기의 Enter 동작 (jsdom에서 `isComposing`·`keyCode 229`·`(pointer: coarse)` 모의만).
- `cancelled`/`blocked` 렌더링의 브라우저 확인 (서버가 아직 보내지 않음, 단위 테스트만).
- 375px에서 매우 긴 공백 없는 텍스트.
- 콘솔 오류의 연속 캡처.

## 커밋

브랜치 `feature/m1-chat-streaming-web`. 이 문서 갱신 시점에는 아직 커밋·푸시·PR 게시 전이다 (소유자 요청 시 게시). 해시는 문서에 적지 않는다.

## 후속 작업

전체 목록은 [프로젝트 현황의 I6b 후속 작업](../PROJECT_STATUS.md#i6b-후속-작업)에 있다. 요약:

- (선택 a) 목록 새로 읽기가 진행 중인 더 보기를 조용히 취소할 수 있다 (다시 클릭하면 동작). 페이지가 늘지 않았으면 "읽지 않음"으로 취급하는 보정이 선택 사항.
- (선택 b) POST 응답보다 먼저 붙은 스트림이 이미 끝난 좁은 경로에서 `send`가 방금 설정된 완료 안내를 비울 수 있다.
- F4: `PATCH /api/sessions/:id`가 설치되지 않은 모델을 받아들인다 (UI 선택기가 막고 있음). 백엔드 후속이며 DQ2 전송 차단은 유지한다.
- 긴 프롬프트의 시작 타임아웃 운영 메모, 실제 IME·터치 미검증, web 번들 500 kB 경고(기존, 558 kB).
- I7: 취소·재개·유예.

## 미해결 질문

없음
