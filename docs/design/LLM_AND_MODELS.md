# LLM·모델 레지스트리·Context Builder

최종 수정: 2026-11-29

> 합의된 설계이며 아직 구현되지 않았다. 모델 레지스트리는 `config/models.yaml` (zod 검증).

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
- 토큰 계산: `@huggingface/tokenizers` 0.2.0 (M1 I3에서 `@huggingface/transformers` 대신 채택, [ADR-029](../DECISIONS.md)). 파일은 `make tokenizers`로 고정 리비전을 받아 로컬에서만 읽고, 없으면 휴리스틱으로 대체한다. 응답 `prompt_eval_count`로 보정. `cached_tokens_est` 기록. 캐릭터 편집기의 추정은 슬롯 ①(시스템 프롬프트, 설명, 성격, 시나리오, 예시 대화)만 세며 플랫폼 규칙·채팅 템플릿은 I5 컨텍스트 빌더에서 추가한다.
- 절단 규칙: ④ 초과 시 오래된 턴부터 제거하되 `summary_watermark` 이후 턴은 제거 금지. 그래도 초과면 ⑤ 축소 + `memory.summarize.urgent.v1` 발행.
- 매크로 치환: `{{char}}`, `{{user}}`, `{{original}}`. `{{char}}`/`{{user}}`는 M1 I4에서 순수 함수 `substituteMacros(text, { char, user })`(`@lcc/shared`의 `packages/shared/src/macros.ts`)로 구현되었다 ([ADR-032](../DECISIONS.md)). 규칙: 대소문자 무시, 한 번만 치환(치환된 값은 다시 검사하지 않음), `{{ char }}`처럼 공백이 있거나 다른 매크로는 그대로 둠, 결과는 평문. `{{user}}`는 페르소나 이름이고 페르소나가 없으면 `macroUserName`이 고정된 캐릭터 버전의 `lang`이 `ko`일 때 "사용자", 그 외 "User"를 준다. 첫 인사는 **원문 그대로** 첫 메시지로 저장하고 **표시 시점**에 웹이 치환한다. I5의 프롬프트 조립도 같은 함수를 재사용한다 (`{{original}}`은 아직 구현되지 않음).
- 매 턴 프롬프트 스냅샷은 `llm_calls.prompt_snapshot`에 기록되어 디버그 패널에서 확인한다.
