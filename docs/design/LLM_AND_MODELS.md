# LLM·모델 레지스트리·Context Builder

최종 수정: 2026-11-30

> 합의된 설계이며 대부분 아직 구현되지 않았다. 구현된 부분: 모델 레지스트리 로더(M0), 매크로 치환(I4), 컨텍스트 빌더 ①②④⑥⑦(I5, 아래 "구현 현황"), **Ollama `/api/chat` 스트리밍 어댑터와 채팅 생성(I6a, 아래 "Ollama `/api/chat` 어댑터")**. 모델 레지스트리는 `config/models.yaml` (zod 검증).

## 모델 레지스트리 (`config/models.yaml`)

- 설치된 Ollama 모델: `qwen3:8b`, `bge-m3`, `exaone3.5:7.8b`, `llama3.1:8b`, `qwen2.5:7b` (그리고 사용 불가한 `x/flux2-klein:4b`).

| 프로필 | 용도 | 비고 |
|---|---|---|
| `qwen3-8b` (기본) | chat + summarize | `num_ctx` 16384, `think` false, temperature 0.8, top_p 0.9, top_k 20, repeat_penalty 1.05, tokenizer `Qwen/Qwen3-8B`, Apache-2.0 |
| `exaone-3.5-7.8b` | chat | 비상업 라이선스 |
| `mistral-nemo-12b` | chat | `num_ctx` 8192 |
| `gemma3-12b` | chat | `num_ctx` 8192 |
| `qwen3-4b` | chat | |
| `bge-m3` | embed | dim 1024 |
| `flux2-klein-4b` | image | mflux 사용 ([이미지](IMAGE_GENERATION.md)) |

- `num_ctx`는 **프로필 단위 고정** (요청마다 바뀌면 Ollama가 재로드).
- 시작 시 `/api/tags`와 대조해 미설치 모델은 UI에서 비활성 + `ollama pull` 안내. `GET /api/models`가 레지스트리 + 설치 여부를 제공.
- Ollama 권장 환경변수: `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0`, `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_MAX_LOADED_MODELS=2`, `OLLAMA_KEEP_ALIVE=30m`.
- Ollama는 v0.32.6(2026-08)에서 이미지 생성을 제거했다. 설치된 0.40.18에서 `x/flux2-klein`은 "image generation models are not currently supported" 에러. 이미지 생성은 Ollama를 쓰지 않는다 ([ADR-007](../DECISIONS.md)).
- 요약·사실 추출은 Ollama `format`에 JSON Schema를 지정한다. 응답 언어는 캐릭터 버전의 `lang`.

## Context Builder

배치 순서 (prefix cache 보존):

| 순서 | 역할 | 내용 | 변경 빈도 |
|---|---|---|---|
| ① | system | 플랫폼 규칙 + 캐릭터 정의 + 예시대화 | `character_version` 단위 고정 |
| ② | system | 사용자 페르소나 + 고정 노트 + 핵심 사실(중요도 ≥8) | |
| ③ | system | 장기 요약 (계층형) | 워터마크 이동 시에만 변경 |
| ④ | user/assistant… | 최근 K턴 | append only |
| ⑤ | system | 검색된 기억 + 트리거된 로어북 | 매 턴 변경 |
| ⑥ | system | post-history 지시 (길이, 언어=`lang`, 시점) | |
| ⑦ | user | 최신 메시지 | |

- 토큰 예산 (16k): ① ≤3000, ② ≤700, ③ ≤1500, ⑤ ≤1500, 출력 예약 1000, ④ 나머지. 프로필별 비율 설정.
- 토큰 계산: `@huggingface/tokenizers` 0.2.0 (M1 I3에서 `@huggingface/transformers` 대신 채택, [ADR-029](../DECISIONS.md)). 파일은 `make tokenizers`로 고정 리비전을 받아 로컬에서만 읽고, 없으면 휴리스틱으로 대체한다. 응답 `prompt_eval_count`로 보정(I6 이후 계획). `cached_tokens_est` 기록. 캐릭터 편집기의 추정은 **작성자 필드**(시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화)만 영구히 센다 (I5 소유자 결정 Q6 = B). 플랫폼 템플릿과 채팅 템플릿 오버헤드는 컨텍스트 빌더가 모델 컨텍스트 예산용으로 센다 ([ADR-034](../DECISIONS.md)).
- 절단 규칙: ④ 초과 시 오래된 턴부터 제거하되 `summary_watermark` 이후 턴은 제거 금지. 그래도 초과면 ⑤ 축소 + `memory.summarize.urgent.v1` 발행.
- 매크로 치환: `{{char}}`, `{{user}}`, `{{original}}`. `{{char}}`/`{{user}}`는 M1 I4에서 순수 함수 `substituteMacros(text, { char, user })`(`@lcc/shared`의 `packages/shared/src/macros.ts`)로 구현되었다 ([ADR-032](../DECISIONS.md)). 규칙: 대소문자 무시, 한 번만 치환(치환된 값은 다시 검사하지 않음), `{{ char }}`처럼 공백이 있거나 다른 매크로는 그대로 둠, 결과는 평문. `{{user}}`는 페르소나 이름이고 페르소나가 없으면 `macroUserName`이 고정된 캐릭터 버전의 `lang`이 `ko`일 때 "사용자", 그 외 "User"를 준다. 첫 인사는 **원문 그대로** 첫 메시지로 저장하고 **표시 시점**에 웹이 치환한다. I5의 프롬프트 조립도 같은 함수를 재사용한다 (`{{original}}`은 아직 구현되지 않음).
- 매 턴 프롬프트 스냅샷은 `llm_calls.prompt_snapshot`에 기록되어 디버그 패널에서 확인한다.

### 구현 현황 (M1 I5, as built)

M1 I5는 위 표의 슬롯 중 **①②④⑥⑦**을 구현한다 (③ 요약, ⑤ 기억·로어북은 M3 이후). 소유자 결정과 근거는 [ADR-034](../DECISIONS.md), 기능 기록은 [M1 컨텍스트 빌더](../features/2026-11-30-m1-context-builder.md).

- **위치·형태**: `apps/api/src/chat-context/context-builder.ts`의 `buildChatContext(input): Result<ChatContext, ContextOverflowError>`. 순수·동기·결정적 함수이며 I/O·로깅·Nest 의존이 없다. 호출은 I6이 한다 (I5에는 HTTP·UI·Nest provider가 없다).
- **입력**: `characterName`(현재 이름, `{{char}}`), 고정된 버전의 내용(`lang` 포함), 페르소나(`{ name, description }` 또는 `null`), 프로필(`id`, `num_ctx`, `tokenizer`), 활성 경로의 `history`(루트부터, **최신 사용자 메시지와 생성 중인 리프는 포함하지 않는다**: 호출자 계약), `latestUserMessage`, 토큰 추정기(`method`, `tokenizerId`, `count`). 읽기 경로는 [데이터 모델](../DATA_MODEL.md#채팅-컨텍스트-읽기-m1-i5).
- **배치**: `[system ①] [system ② (페르소나가 있을 때)] [기록 user/assistant…] [system ⑥] [user ⑦]`. ①②⑥은 각각 별도 system 메시지, 모든 프로필 공통. ① = 플랫폼 `preamble` + `"\n\n"` + 캐릭터 정의(`buildCharacterDefinitionText`: 시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화 중 비어 있지 않은 것). ② = `personaIntro` + 페르소나 설명(있을 때). ⑥ = `postHistory` + 캐릭터의 `postHistoryInstructions`(있을 때), 항상 존재. 매크로 `{{char}}`/`{{user}}`는 모든 텍스트(기록·⑦ 포함)에 한 번 치환한다.
- **기록 필터**: `user`/`assistant`이고 `complete`, 또는 `cancelled`이면서 공백이 아닌 내용만 포함. `failed`·`streaming`·`blocked`·공백뿐인 `cancelled`는 제외하며 개수에 세지 않는다. "중단됨" 표식은 넣지 않는다.
- **예산**: `available = max(0, num_ctx - 1000)`. 비용 = 본문 추정 + 메시지당 8, 프롬프트당 고정 16. 토크나이저가 프로필과 일치하지 않거나 휴리스틱이면 본문 추정에 120%(올림)를 곱한다. 고정 슬롯(①②⑥⑦) 합이 `available`을 넘으면 `context_overflow`(`requiredTokens`, `availableTokens`)이고 LLM을 호출하지 않는다. 아니면 남은 예산에 기록을 **최신부터 거꾸로** 담고 처음 안 들어가는 메시지에서 멈춘다(연속된 최신 구간, 첫 인사도 일반 기록). 출력 `maxTokens` 1000. 위 ① ≤3000 등 서브 예산은 코드로 강제하지 않는다 (참고용).
- **출력**: `messages`, `truncated`, `includedCount`, `excludedCount`, `firstIncludedMessageId`, `estimatedPromptTokens`, `estimate`(방식, 토크나이저 ID, 프로필 일치 여부), `numCtx`, `maxTokens`. 제외 안내(D13, ADR-022)는 I6이 SSE `meta`로 한 번 보낸다 (Q7).
- **① 안정성**: 머리말의 `{{user}}` 때문에 ①은 같은 버전·캐릭터 이름·`{{user}}` 값에서 바이트 단위로 같다. 한 대화 안에서는 페르소나가 고정이라 안정적이다.
- **Ollama 템플릿 동작**: `qwen3` 템플릿은 system 메시지를 모두 맨 위 블록에 합치므로 ⑥은 실제 프롬프트에서 기록 뒤에 오지 않는다. `gemma3`, `mistral`은 **미검증**(후속: `ollama show --template`로 확인).
- **측정 (실제 Qwen3 토크나이저, 통합 테스트)**: 빌더 추정 대비 실제 ChatML 토큰 수(system 합치기, ` /no_think`, 빈 think 프라이머 포함) — ko 196/177, ko+페르소나 230/195, en 169/144, ja 202/169, 이모지·코드 247/222. 토크나이저 로드 약 199 ms. 시간: (a) 스키마 최대 크기의 ① → 초과 오류 134 ms (available 15384), (b) 약 3000 토큰 ① + 짧은 메시지 2000개(16k 컨텍스트) 10 ms, 포함 690개, 추정 15369, (c) 메시지 10,000개(16k) 11 ms, 포함 759개, 추정 15376. 모두 단일 스레드 동기 실행이며 통합 테스트는 5000 ms 미만을 단언한다. 실제 Ollama `prompt_eval_count`와의 대조는 하지 않았다 (I6 이후).

### 플랫폼 템플릿 (I5, D15)

소스: `apps/api/src/chat-context/platform-templates.ts`의 `PLATFORM_TEMPLATES` (`as const satisfies Readonly<Record<CharacterLang, PlatformTemplate>>`). 언어는 고정된 캐릭터 버전의 `lang`. 안전 정책은 담지 않으며(Q5) 소유자가 PR에서 문구를 검토한다. 매크로는 `{{char}}`/`{{user}}`만 쓴다. 문구는 소스가 단일 원천이고 아래는 2026-11-30 시점의 사본이다.

| 언어 | 슬롯 | 문구 |
|---|---|---|
| ko | ① `preamble` | 지금부터 롤플레이 대화를 합니다. 당신은 {{char}}입니다. 아래 캐릭터 설정에 따라 {{char}}의 입장에서만 말하고 행동하세요. {{user}}의 대사나 행동은 대신 쓰지 마세요. |
| ko | ② `personaIntro` | 대화 상대의 이름은 {{user}}입니다. |
| ko | ⑥ `postHistory` | {{char}}의 다음 응답을 한국어로 쓰세요. {{char}}의 시점에서 대사와 행동을 묘사하고, 응답은 세 문단 이내로 유지하세요. |
| en | ① `preamble` | This is a roleplay conversation. You are {{char}}. Speak and act only as {{char}}, following the character definition below. Do not write {{user}}'s dialogue or actions. |
| en | ② `personaIntro` | The person you are talking with is {{user}}. |
| en | ⑥ `postHistory` | Write {{char}}'s next reply in English. Describe {{char}}'s dialogue and actions from {{char}}'s point of view, and keep the reply within three paragraphs. |
| ja | ① `preamble` | これからロールプレイの会話を行います。あなたは{{char}}です。以下のキャラクター設定に従い、{{char}}としてのみ話し、行動してください。{{user}}の台詞や行動を代わりに書かないでください。 |
| ja | ② `personaIntro` | 会話の相手の名前は{{user}}です。 |
| ja | ⑥ `postHistory` | {{char}}の次の返答を日本語で書いてください。{{char}}の視点で台詞と行動を描写し、返答は三段落以内に収めてください。 |

한국어 머리말은 코드 리뷰(CR-2)에서 `{{char}}로서만`이 받침 있는 이름 뒤에서 어색하다는 지적에 따라 `{{char}}의 입장에서만`으로 바꿨다.

### Ollama `/api/chat` 어댑터 (M1 I6a, as built)

`LlmProvider.chat`의 Ollama 구현이다 (`packages/adapters/src/ollama/`: `ollama-llm-provider.ts`의 `OllamaLlmProvider`, `ollama-http-client.ts`의 `chatStream`, `ollama-chat.ts`의 요청 본문 빌더·NDJSON 스키마·파서, `llm-chat-error.ts`의 `LlmChatError`). api는 `LLM_PROVIDER` 토큰(`apps/api/src/infra/llm.module.ts`)으로 주입한다. 결정은 [ADR-035](../DECISIONS.md).

**요청**: `POST {OLLAMA_BASE_URL}/api/chat`, 헤더 `content-type: application/json`, `accept: application/x-ndjson`. 본문:

| 필드 | 값 |
|---|---|
| `model` | 프로필의 모델 태그 |
| `messages` | 컨텍스트 빌더의 `[{role, content}]` 그대로 (**구조화된 메시지만**: `prompt`, `raw`, `template`, `system`, `keep_alive` 없음) |
| `stream` | `true` |
| `think` | 프로필에 `think`가 있을 때만 (`qwen3-8b`는 `false`) |
| `options.num_ctx` | 컨텍스트의 `numCtx` (= 프로필 `num_ctx`, 예 16384) |
| `options.num_predict` | `maxTokens` (1000) |
| `options.temperature` / `top_p` / `top_k` / `repeat_penalty` | 프로필 값(`top_p`, `top_k`, `repeat_penalty`)은 `LlmChatRequest` 옵션에서 camelCase(`topP`, `topK`, `repeatPenalty`)이고 Ollama에는 snake_case 필드로 보낸다. 정의되지 않은 값은 생략 |
| `options.seed`, `format` | 요청에 있을 때만 (JSON Schema는 `format`) |

**응답 (NDJSON, 줄마다 zod 검증, 비엄격 객체라 미래 필드를 허용)**:

- 진행 줄: `{ model, created_at, message: { role, content }, done: false }`. `think: false`에서는 `thinking` 필드가 없다 (로컬 Ollama 0.40.18에서 관찰). `thinking`이 오면 **버리고** 유휴 타이머도 갱신하지 않는다. `message.content !== ''`이면 토큰 청크가 된다.
- 마지막 줄: `{ ..., message: { content: '' }, done: true, done_reason, total_duration, load_duration, prompt_eval_count, prompt_eval_cached_count, prompt_eval_duration, eval_count, eval_duration }` (duration은 나노초). 관찰: `num_predict`에 닿으면 `done_reason`은 `length`.
- `finishReason`: `done_reason === 'length'`이면 `length`, 그 외는 `stop`.
- 사용량: `promptTokens = prompt_eval_count ?? null`, `promptCachedTokens = prompt_eval_cached_count ?? null`, `completionTokens = eval_count ?? 0`, `promptEvalMs`/`evalMs`/`totalMs` = `round(ns / 1e6)` 또는 `null`. `messages.prompt_tokens`에는 `prompt_eval_count`를 **그대로** 저장하고 캐시 수는 로그에만 남는다. **`prompt_eval_count`는 캐시된 토큰을 포함한다** (I6b 브라우저 QA에서 실제 Ollama로 확인, 2026-11-30). 같은 QA에서 `prompt_eval_count` ÷ 빌더 추정치 비율은 **0.88~0.99**였다 (추정치가 실제보다 1~12% 많아 안전한 쪽이다). 약 14.7k 토큰 프롬프트의 첫 토큰까지는 약 101 s로 `GENERATION_START_TIMEOUT_MS` 기본 120 s에 근접했다 ([운영 메모](../PROJECT_STATUS.md#i6b-후속-작업)).
- 파서 규칙: `TextDecoder({stream:true})`로 `\n` 분할(CR 제거, 빈 줄 건너뜀), 줄 하나가 1 MiB(문자)를 넘으면 `invalid_response`, 종료 줄 뒤에는 리더를 취소한다.

**오류 분류** (`LlmChatError.failure`, 메시지는 고정된 일반 문구이며 Ollama 오류 본문·URL은 복사하지 않는다):

| 상황 | `failure.kind` | 러너가 매핑하는 `errorCode` |
|---|---|---|
| fetch 거부(연결 실패) 또는 본문 읽기 실패, 신호가 중단되지 않았을 때 | `connection` | `ollama_unavailable` |
| HTTP **404** (본문은 읽지 않고 상태 코드로만 판단. 모델 태그를 함께 담음) | `model_not_installed` | `model_not_installed` |
| 그 외 비 2xx | `http_status` (상태만) | `internal` |
| 본문 없음, JSON 파싱·스키마 실패, 너무 긴 줄, `done:true` 없이 종료 | `invalid_response` | `internal` |
| `{"error": "..."}` 줄 (본문 복사 안 함) | `stream_error` | `internal` |
| 신호 중단 | 어댑터가 `signal.reason`을 다시 던진다 | 이유가 `GenerationTimeoutError`면 `timeout`, `GenerationShutdownError`면 `interrupted` |
| 그 외 예외 (DB 오류 포함) | - | `internal` |

타임아웃: 러너가 시작 타이머(`GENERATION_START_TIMEOUT_MS`, 첫 토큰 또는 `done`까지)와 유휴 타이머(`GENERATION_IDLE_TIMEOUT_MS`, 청크마다 재설정)로 `AbortController`를 중단한다. 최댓값 300000은 undici의 `headersTimeout`/`bodyTimeout` 300초 때문이다. M1 프로필은 `think:false` 또는 `think` 미지정이라 사고 단계가 유휴 타이머를 늘리지 못하는 문제는 해당 없다 (thinking 모델 지원은 후속).

**설치된 모델 목록**: `listInstalledModels`는 `/api/tags` 결과를 `{ name, sizeBytes, digest, modifiedAt }`로 바꾼다. 오류는 중단 → `aborted`, 타임아웃·연결·HTTP 상태 → `unavailable`, 잘못된 응답 → `invalid_response`.

**컨텍스트 → 요청 매핑** (`apps/api/src/chat/llm-request.ts`의 `toLlmChatRequest`): `{ profileId, model, messages: context.messages, numCtx: context.numCtx, options: { think(있을 때), temperature, topP, topK, repeatPenalty, maxTokens: context.maxTokens } }`. 종단 간 테스트가 `FakeLlmProvider.chatCalls`로 `messages`가 `buildChatContext` 출력과 같음(기록 = 활성 경로에서 새 사용자 메시지·생성 중 리프 제외, 마지막 = 새 메시지)을 확인한다.

**알려진 한계**: 리터럴 특수 토큰은 재작성하지 않는다 ([ADR-037](../DECISIONS.md), M5 hard gate). 기록·① 추정은 여전히 휴리스틱 보정 120%이며 `prompt_eval_count` 대비 비율(`estimateRatio`)이 생성마다 로그에 남아 여유가 충분한지 확인할 수 있다.
