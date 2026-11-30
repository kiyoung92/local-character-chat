# 데이터 모델

최종 수정: 2026-11-30

> **M1 I6a 갱신 (2026-11-30)**: 마이그레이션이 5개(`0000`~`0004`)가 되었다. `0004_chat_streaming`이 `idempotency_keys` 테이블(27번째 테이블), `messages.error_code`, `messages_streaming_idx`, `messages`의 CHECK 4개를 추가했다 (아래 `### 채팅 스트리밍 스키마 (M1 I6a)`, `### 전송 트랜잭션 (M1 I6a)`, `### 메시지 목록 페이지네이션 (M1 I6a)`). 아래 "마이그레이션 4개" 서술은 I2~I5 시점 기준이다.
>
> **M1 I2 갱신**: 마이그레이션이 4개(`0000`~`0003`)가 되었다. `0003_personas_soft_delete`가 `personas.deleted_at`, 부분 인덱스, CHECK를 추가했다 (아래 `### 페르소나 soft delete (M1 I2)`). 아래 M0 서술의 "마이그레이션 3개"는 M0 시점 기준이다.
>
> **M1 I3 갱신**: 캐릭터 CRUD·버전 발행은 **스키마·마이그레이션 변경이 없다** (아래 `### 캐릭터 버전 발행 (M1 I3)`). 마이그레이션은 여전히 4개(`0000`~`0003`)다.
>
> M0에서 `packages/db`에 Drizzle 스키마 26개 테이블과 마이그레이션 3개(`0000`~`0002`, M0 보강 포함)로 구현되었다 (drizzle-orm 0.45.4 / drizzle-kit 0.31.11, PostgreSQL 16 + pgvector 0.8.7 + pg_trgm). 아래 `엔티티`의 SQL 요약은 설계 §11이며, 실제 제약·인덱스·삭제 정책은 `### M0 구현 확정 사항`이 우선한다. 스키마 원본은 `packages/db/src/schema/*.ts`.

## ER 다이어그램

```mermaid
erDiagram
  users ||--o{ personas : owns
  users ||--o{ characters : owns
  users ||--o{ chat_sessions : owns
  users ||--o{ idempotency_keys : owns
  chat_sessions ||--o{ idempotency_keys : keyed
  characters ||--o{ character_versions : has
  characters ||--o{ lorebook_entries : has
  characters ||--o{ character_assets : has
  characters ||--|| character_search : indexed
  characters ||--o{ image_generations : requests
  characters ||--o{ character_imports : imported
  characters }o--o{ tags : tagged
  chat_sessions ||--o{ messages : contains
  messages ||--o{ messages : parent
  chat_sessions ||--o{ session_summaries : has
  chat_sessions ||--o{ memory_facts : has
  chat_sessions ||--o{ pinned_notes : has
  chat_sessions ||--o{ memory_chunks : has
  chat_sessions ||--o{ llm_calls : traced
  chat_sessions }o--|| character_versions : pinned
  chat_sessions }o--o| personas : uses
  blobs ||--o{ blob_variants : variants
  blobs ||--o{ character_assets : referenced
  image_generations ||--o{ image_generation_outputs : outputs
  image_generation_outputs }o--|| blobs : image
```

## 엔티티

```sql
users(id uuid pk, display_name, created_at)                -- 'local' 1행 시드
personas(id, owner_id, name, description, is_default, created_at, updated_at, deleted_at)  -- deleted_at: soft delete (0003)
characters(id, owner_id, name, visibility, current_version_id, created_at, updated_at, deleted_at)
character_versions(id, character_id, version_no, description, personality, scenario, greeting,
  alternate_greetings jsonb, example_dialogs jsonb, system_prompt, post_history_instructions,
  creator_notes jsonb, lang, prompt_hash, source_card jsonb, created_at)  -- 불변, UNIQUE(character_id, version_no)
character_tags / tags
character_search(character_id pk, search_text, embedding vector(1024))  -- gin trgm, hnsw
lorebook_entries(id, character_id, keys text[], secondary_keys text[], content, priority,
  insertion_order, position, constant, enabled, use_semantic, embedding vector(1024), embed_model)
chat_sessions(id, owner_id, character_id, character_version_id, persona_id, model_profile_id,
  rerank_mode text default 'inherit', active_leaf_id, summary_watermark_id, title,
  greeting_index, last_active_at, created_at, deleted_at)
messages(id uuid pk UUIDv7, session_id, parent_id, role, content,
  status streaming|complete|cancelled|failed|blocked, model_profile_id, prompt_tokens,
  completion_tokens, finish_reason stop|length (0004 CHECK), error_code (0004, failed 행만), feedback smallint, created_at, edited_at)
  INDEX(session_id, id), INDEX(parent_id), 부분 INDEX(id) WHERE status='streaming' (0004)
idempotency_keys(owner_id, key, session_id, request_hash, user_message_id, assistant_message_id, created_at)  -- 0004, PK(owner_id, key), messages FK 없음
session_summaries(id, session_id, level, start_msg_id, end_msg_id, content, token_count, branch_leaf_id, created_at)
  UNIQUE(session_id, level, start_msg_id, end_msg_id)
memory_facts(id, session_id, subject, predicate, object, importance smallint, source_msg_ids uuid[],
  superseded_by, branch_leaf_id, created_at)
pinned_notes(id, session_id, content, sort_order)
memory_chunks(id text pk hash, session_id, start_msg_id, end_msg_id, text, embedding vector(1024),
  embed_model, branch_leaf_id, invalidated_at)  -- hnsw, gin trgm, partial index(session_id) where invalidated_at is null
outbox(id bigserial pk, topic, key, envelope jsonb, created_at, published_at)  -- partial index where published_at is null
processed_events(consumer, event_id, processed_at, PK(consumer, event_id))
dead_letters(id, topic, key, envelope jsonb, error, attempts, created_at, replayed_at)
app_settings(key pk, value jsonb, updated_at)
gpu_lease(id smallint pk default 1, mode shared|exclusive, holder, expires_at)
llm_calls(id, session_id, message_id, profile_id, purpose chat|summarize|extract|embed|rerank|image_prompt,
  prompt_snapshot jsonb, prompt_tokens, cached_tokens_est, completion_tokens, ttft_ms, total_ms,
  rerank_applied, rerank_provider, rerank_ms, fallback_reason, error, created_at)
blobs(id text pk sha256, mime, byte_size, width, height, created_at)
blob_variants(blob_id, variant original|512|256, variant_blob_id, PK(blob_id, variant))
character_assets(id, character_id, kind avatar|background|expression, name, blob_id, is_primary,
  source upload|generated|card_import, created_at)  -- partial unique: 대표 아바타 1개
image_generations(id, character_id, model_profile_id, prompt, negative_prompt, seeds int[], steps,
  width, height, status, error, created_at)
image_generation_outputs(generation_id, blob_id, seed, chosen)
character_imports(id, character_id, original_blob_id, spec, created_at)
```

### 설계 규칙

- 모든 소유 테이블에 `owner_id` 유지 (멀티유저 대비). `users`에는 `local` 1행 시드.
- `character_versions`는 불변. 세션은 `character_version_id`에 고정된다. 응답 언어는 버전의 `lang`.
- `messages.id`는 UUIDv7. 분기는 `parent_id` 트리.
- **분기 경로**: `active_leaf_id`에서 재귀 CTE로 `parent_id` 추적. 결과는 api 메모리 캐시, 메시지 이벤트로 무효화.
- **메시지 수정/재생성** = 형제 노드 생성 + `active_leaf_id` 이동.
- **삭제 전파**: soft delete + 이벤트 → Purger가 물리 삭제.
- **청크 ID** = hash(session_id, start_msg, end_msg, embed_model_version). 분기 대응 `branch_leaf_id`, 무효화는 `invalidated_at`.
- **사실 충돌**: 기존 사실의 `superseded_by` 설정 (이력 보존, 주입 제외).
- **임베딩 모델 교체**: `embed_model` 컬럼 + 재색인 blue/green.
- **outbox**: 발행 완료 행은 7일 후 정리. `published_at is null` 부분 인덱스.
- **멱등 consumer**: `processed_events(consumer, event_id)`를 결과 저장과 같은 트랜잭션에 기록.
- `character_assets`: 대표 아바타(`is_primary`)는 캐릭터당 1개를 부분 유니크 인덱스로 보장.
- `rerank_mode`: `inherit`/`on`/`off` (기본 `inherit`).
- 벡터 차원은 `bge-m3` dense 1024.
- DB jsonb 컬럼은 읽을 때 zod 검증한다.

### M0 구현 확정 사항

**일반 규칙**
- 컬럼 이름은 명시적 snake_case. 타임스탬프는 `timestamptz`(`mode: 'date'`, `not null default now()`). UUID PK 기본값은 `gen_random_uuid()`, ID 컬럼에는 `@lcc/shared` 브랜드 타입을 `$type<>()`으로 부여.
- **enum은 `pgEnum`이 아닌 `text` + CHECK** ([ADR-015](DECISIONS.md)). CHECK 값은 `@lcc/shared`의 `as const` 배열에서 생성하며 값은 `/^[a-z0-9_]+$/`로 검증 후 SQL에 반영. 값 추가는 제약을 `NOT VALID` + `VALIDATE`로 교체하는 방식.
- `messages.id`는 DB 기본값이 없고 **앱이 UUIDv7을 제공**(`$defaultFn(v7)`).
- 메시지 범위 참조 컬럼(`start_msg_id`, `end_msg_id`, `branch_leaf_id`, `source_msg_ids`)과 `llm_calls.message_id`는 **FK가 아니다**. 파생 행이며 세션 cascade 또는 Purger가 정리한다 (트레이스는 비동기로 쓰여 순서 보장이 없기 때문).
- `model_profile_id`는 FK 없이 `config/models.yaml`의 id를 가리키는 text.
- 순환 FK(`characters`↔`character_versions`, `chat_sessions`↔`messages`)는 `AnyPgColumn` 타입으로 선언, 마이그레이션에서는 `ALTER TABLE`로 후행 추가.
- `character_versions` 불변성은 **DB 트리거**(`0002_character_versions_guard`)로 강제한다 ([ADR-018](DECISIONS.md)): `BEFORE UPDATE OR DELETE`, UPDATE와 단독 DELETE는 SQLSTATE `23000`으로 거부, 캐릭터/사용자 cascade에 의한 삭제는 허용. 함수는 `SET search_path = pg_catalog, public`, 이름은 `public.` 한정, SECURITY INVOKER.
- jsonb 컬럼은 `$type<>()`만 지정. 읽기 시 zod 검증은 M1부터 리포지토리에서 수행.

**FK 삭제 정책**

| 정책 | 대상 |
|---|---|
| `cascade` | 소유 관계 대부분: `personas`/`tags`/`characters`/`chat_sessions` → `users`, `character_versions`/`lorebook_entries`/`character_assets`/`image_generations`/`character_imports`/`character_search`/`character_tags` → `characters`, `chat_sessions.character_id`, `chat_sessions.character_version_id`, `messages.session_id`, `messages.parent_id`, 세션 하위(`session_summaries`/`memory_facts`/`pinned_notes`/`memory_chunks`/`llm_calls`), `blob_variants.blob_id`, `image_generation_outputs.generation_id` |
| `set null` | `characters.current_version_id`, `chat_sessions.persona_id`, `chat_sessions.active_leaf_id`, `chat_sessions.summary_watermark_id`, `memory_facts.superseded_by` |
| `restrict` | blob 참조: `blob_variants.variant_blob_id`, `character_assets.blob_id`, `image_generation_outputs.blob_id`, `character_imports.original_blob_id` |

- 주의: `character_version` 단독 삭제는 `chat_sessions.character_version_id` cascade로 고정된 대화를 지우게 되므로 `0002` 트리거가 막는다 (캐릭터 삭제 cascade 경유만 허용).
- `messages.parent_id`는 복합 FK `messages_session_parent_fk (session_id, parent_id) → messages(session_id, id) ON DELETE CASCADE`로, 부모는 같은 세션의 메시지만 가능하다 (`messages_session_id_id_uq` UNIQUE(`session_id`,`id`)가 참조 대상). 메시지 서브트리 삭제는 **M2**(분기·삭제)에서 구현한다. 그때는 단일 재귀 `DELETE`로 하고 `active_leaf_id`를 먼저 옮긴다 (깊은 cascade 재귀 위험). M1에는 이 삭제를 호출하는 곳이 없어 I6a에서 M2로 태그를 옮겼다.

**주요 인덱스/제약 (구현됨, 통합 테스트로 `pg_indexes` 검증)**
- HNSW(`vector_cosine_ops`): `character_search.embedding`, `memory_chunks.embedding`
- GIN(`gin_trgm_ops`): `character_search.search_text`, `memory_chunks.text`
- FK 지원 인덱스 (M0 보강): `chat_sessions_character_version_id_idx`, `chat_sessions_persona_id_idx`, `chat_sessions_active_leaf_id_idx`, `chat_sessions_summary_watermark_id_idx`, `character_assets_character_kind_idx`, `character_imports_original_blob_id_idx`, `memory_chunks_session_id_idx`(부분 인덱스 `invalidated_at is null` 유지), `memory_facts_session_id_idx`(전체 인덱스, 기존 부분 인덱스를 대체), `memory_facts_superseded_by_idx`, `characters_current_version_id_idx`
- 부분 인덱스: `outbox(id) where published_at is null`, `memory_chunks(session_id) where invalidated_at is null`, `personas(owner_id) where is_default`, `personas(owner_id, created_at, id) where deleted_at is null` (`personas_owner_created_idx`, 0003), `character_assets(character_id) where kind='avatar' and is_primary` (유니크), `image_generation_outputs(generation_id) where chosen` (유니크)
- 유니크: `messages_session_id_id_uq (session_id, id)`, `character_versions(character_id, version_no)`, `session_summaries(session_id, level, start_msg_id, end_msg_id)`, `tags(owner_id, name)`
- 일반 인덱스: `messages(session_id, id)`, `messages(parent_id)` 등
- CHECK: `blob_variants_distinct_check`(`blob_id <> variant_blob_id`), 벡터 차원은 타입으로 `vector(1024)`, `gpu_lease.id = 1`(싱글톤), `memory_chunks.id`/`blobs.id`는 64 hex 형식, `messages.feedback in (-1,1)`, `memory_facts.importance 1..10` 등

**설계 대비 차이/추가**
- `outbox.created_at`은 설계 §11에 맞춰 **유지**한다 (구현 계획 D8은 "없음"이라 했으나 설계 문서를 따름).
- 설계에 문자 그대로 없던 추가 컬럼: `lorebook_entries.updated_at`, `pinned_notes.updated_at`, `memory_chunks.created_at`, `character_search.embed_model`. enum 값 집합은 설계가 침묵한 곳(visibility, lorebook position, image generation status)을 구현 시 정함.
- 설계 §12 `Idempotency-Key` 저장용 테이블은 §11에 없었고 M1의 전방 마이그레이션으로 추가하기로 했다. I2에서 I6으로 옮겼으며 **I6a의 `0004_chat_streaming`에서 `idempotency_keys`로 도입되었다** (아래 `### 채팅 스트리밍 스키마 (M1 I6a)`).

**Pool 서버 측 타임아웃 (M0 보강, `packages/db/src/client.ts`)**: 앱 풀 기본 `statement_timeout` 30초, `idle_in_transaction_session_timeout` 60초. 0이면 pg가 시작 파라미터를 보내지 않으므로 `options`로 명시적 `-c ...=0`을 보낸다 (migrate CLI는 0/0). 음수·비정수는 `RangeError`. 클라이언트별 `'error'` 리스너가 있어 서버 측 연결 종료(25P03 등)로 프로세스가 죽지 않는다. 알려진 한계: `DATABASE_URL` 쿼리 파라미터가 풀 설정을 덮어쓸 수 있다 ([프로젝트 현황](PROJECT_STATUS.md)).

**M0 보강에서 해소된 DB 권고**: FK 인덱스, 같은 세션 부모만 허용하는 복합 FK, `blob_variants` 자기 참조 CHECK, pool 서버측 타임아웃, 스키마 drift 검사(`make db-drift`), `character_versions` 가드 트리거. 남은 후속(M2 outbox/`processed_events` 보존, M4 HNSW 필터 검색)은 [프로젝트 현황](PROJECT_STATUS.md).

### 페르소나 soft delete (M1 I2)

마이그레이션 `0003_personas_soft_delete` ([ADR-026](DECISIONS.md)). 스키마 원본은 `packages/db/src/schema/users.ts`.

- `personas.deleted_at timestamptz` (nullable): 삭제 시각. `NULL`이면 활성. 삭제는 복원할 수 없다 (복원 UI/API 없음).
- 부분 인덱스 `personas_owner_created_idx (owner_id, created_at, id) WHERE deleted_at IS NULL`: 활성 페르소나 목록(`created_at`, `id` 오름차순) 조회용.
- CHECK `personas_deleted_not_default_check`: `deleted_at IS NULL OR NOT is_default` (삭제된 페르소나는 기본일 수 없다).
- 기존 부분 유니크 인덱스 `personas_owner_default_uq`(`personas(owner_id) WHERE is_default`)는 **그대로 유지**한다 (옵션 B). CHECK 때문에 삭제된 행은 `is_default=false`이므로 이 인덱스는 사실상 활성 기본만 제한한다.
- **세션 연결 해제는 앱이 한다**: `chat_sessions.persona_id`는 FK `ON DELETE SET NULL`이지만 soft delete는 행을 지우지 않아 FK 동작이 일어나지 않는다. 그래서 `remove`가 같은 트랜잭션에서 `UPDATE chat_sessions SET persona_id = NULL WHERE persona_id = $id AND owner_id = $owner`를 실행한다 (삭제된 대화 포함).
- **기본 유일성과 잠금**: 기본 페르소나를 켜는 쓰기(`create`/`update`의 `isDefault: true`)는 트랜잭션 시작 시 `SELECT id FROM users WHERE id = $owner FOR NO KEY UPDATE`로 owner 행을 잠근 뒤 기존 기본을 해제하고 쓴다. 동시에 여러 요청이 기본을 켜도 직렬화되어 `personas_owner_default_uq` 위반(23505)이 나지 않는다 (위반 시 방어적으로 409). `update`는 대상 행을 `FOR UPDATE`로 잠가 없거나 삭제된 경우 쓰기 전에 `not_found`를 돌려준다.
- **격리 수준 가정**: 저장소는 PostgreSQL 기본 `READ COMMITTED`를 전제로 한다 (명령마다 새 스냅샷을 보므로, owner 행 잠금을 얻은 뒤의 `UPDATE`가 직전 커밋 결과를 본다). 격리 수준을 올리면 이 가정을 다시 검토해야 한다.
- `sessionCount`: `chat_sessions.deleted_at IS NULL`이고 `characters.deleted_at IS NULL`인 캐릭터에 속한 대화만 센다.
- **I4 요구사항 (I4에서 구현됨, 2026-11-29)**: 세션 생성 트랜잭션에서 `persona_id`를 연결할 때 해당 페르소나를 `SELECT ... FOR SHARE`(`deleted_at IS NULL` 조건)로 잠근다. `FOR KEY SHARE`로는 soft delete의 `UPDATE`와 충돌하지 않아 삭제된 페르소나에 세션이 연결될 수 있다 ([ADR-026](DECISIONS.md), [ADR-031](DECISIONS.md)). 생성 대 페르소나 삭제 경쟁 테스트(결정적 잠금 순서 + 20쌍 동시 실행)가 있다 ([세션 생성·조회 (M1 I4)](#세션-생성조회-m1-i4)).
- **Purger (M7)**: soft delete된 페르소나의 물리 삭제는 M7 Purger가 담당한다 (삭제 전파 검증과 함께). 그전까지 `deleted_at`이 있는 행은 남는다.

### 캐릭터 버전 발행 (M1 I3)

기존 테이블(`characters`, `character_versions`)과 제약만 사용하며 마이그레이션은 없다 (롤백은 PR 되돌리기). `characterVersions.lang`에 `.$type<CharacterLang>()`(타입만)과 주석을 추가했고 `make db-drift` 결과는 변하지 않는다. 저장소: `packages/db/src/repositories/characters.ts` ([ADR-027](DECISIONS.md), [ADR-028](DECISIONS.md)).

- **생성**: 한 트랜잭션에서 `characters` INSERT → `character_versions` 버전 1 INSERT(`prompt_hash` 포함) → `characters.current_version_id` UPDATE. 실패하면 전부 롤백.
- **발행**: `READ COMMITTED`. (1) `characters` 행을 단일 테이블 `SELECT ... WHERE id, owner_id, deleted_at IS NULL FOR NO KEY UPDATE`로 잠근다 (조인 없음). (2) 별도 문장으로 `current_version_id`의 `version_no`를 읽어 `baseVersionNo`와 비교한다. 같으면 `baseVersionNo + 1` 버전을 INSERT하고 `current_version_id`와 `updated_at`을 갱신한다. 이전 버전 행은 변하지 않는다 (0002 트리거가 UPDATE/DELETE를 거부). `NO KEY UPDATE`는 발행끼리는 직렬화하고 자식 행 INSERT의 FK 검사(`FOR KEY SHARE`)와는 충돌하지 않는다. 조인한 `FOR UPDATE`는 재평가(EvalPlanQual) 때문에 409가 404로 바뀌므로 쓰지 않는다. `character_versions_character_version_no_uq` 위반(23505)은 방어적으로 409.
- **이름 변경**: `UPDATE characters SET name, updated_at ... WHERE deleted_at IS NULL` (버전 불변).
- **삭제**: `UPDATE characters SET deleted_at = now(), updated_at = now() WHERE deleted_at IS NULL`. `character_versions`와 `chat_sessions`는 건드리지 않는다.
- **삭제된 캐릭터의 대화 숨김은 조인 방식**: `chat_sessions.deleted_at`을 쓰지 않고 읽을 때 `characters.deleted_at IS NULL`을 조인한다 (페르소나 `sessionCount`가 이미 이 방식). **I4 요구사항 (I4에서 구현됨)**: 모든 세션 목록·개수 쿼리가 이 조인을 포함하고, 세션 생성 트랜잭션에서 캐릭터를 `SELECT ... FROM characters WHERE id, owner_id, deleted_at IS NULL FOR SHARE`(조인 없음)로 잠근 뒤 잠금 아래에서 `current_version_id`를 읽어 `chat_sessions.character_version_id`로 고정한다. **이제 저장소로 만든 세션은 진행 중인 발행(`FOR NO KEY UPDATE`)이 커밋될 때까지 기다린다** (`FOR SHARE`와 `FOR NO KEY UPDATE`는 충돌한다). 위 발행 절의 ‘자식 행 INSERT의 FK 검사(`FOR KEY SHARE`)를 막지 않는다’는 FK만으로 자식 행을 넣는 경로를 말하며, 세션 생성 저장소는 의도적으로 더 강한 `FOR SHARE`를 쓴다 ([세션 생성·조회 (M1 I4)](#세션-생성조회-m1-i4)).
- **`sessionCount`** (캐릭터): `chat_sessions`에서 같은 `character_id`·`owner_id`이고 `deleted_at IS NULL`인 행 수 (상관 서브쿼리).
- **목록**: 활성 캐릭터를 `updated_at DESC, id ASC`, `descriptionPreview = left(description, 200)` (문자 단위).
- **`lang`**: `ko`/`en`/`ja`는 zod에서만 검증하고 DB CHECK는 없다 (소유자 승인, 컬럼은 text).
- **`prompt_hash` v1**: 소문자 16진 sha256, `JSON.stringify(["lcc.character-prompt.v1", lang, description, personality, scenario, greeting, alternateGreetings, exampleDialogs, systemPrompt, postHistoryInstructions])`의 UTF-8. 이름·`creator_notes`·`source_card`는 제외. (`packages/db/src/repositories/prompt-hash.ts`)
- **알려진 한계(후속)**: 버전은 상한 없이 누적된다. `current_version_id`와 `chat_sessions.character_version_id`가 같은 캐릭터의 버전이라는 것은 DB가 보장하지 않는다 (복합 FK는 이후 expand 마이그레이션으로 검토, [프로젝트 현황](PROJECT_STATUS.md#i3-후속-작업-i3-리뷰qa에서-도출)).

### 세션 생성·조회 (M1 I4)

기존 테이블(`chat_sessions`, `messages`, `characters`, `character_versions`, `personas`)과 제약만 사용하며 **마이그레이션은 없다** (롤백은 PR 되돌리기, `make db-drift` 변화 없음). 저장소: `packages/db/src/repositories/sessions.ts` ([ADR-031](DECISIONS.md), [ADR-032](DECISIONS.md), 위치·패턴은 [ADR-025](DECISIONS.md)). `READ COMMITTED`를 전제로 한다.

**생성 트랜잭션 (문장 순서가 계약이다)**

1. 캐릭터 잠금: `SELECT id, current_version_id FROM characters WHERE id AND owner_id AND deleted_at IS NULL FOR SHARE` (**단일 테이블, 조인 없음**). 0행이면 `character_not_found`. 발행(`FOR NO KEY UPDATE`)·soft delete `UPDATE`와 충돌하므로 이들과 직렬화되고, 다른 생성의 `FOR SHARE`나 자식 INSERT의 FK 검사(`FOR KEY SHARE`)와는 충돌하지 않는다. 기다린 뒤에는 커밋된 최신 행으로 다시 평가되어 삭제됐으면 0행(404)이다.
2. 버전 읽기: **별도 문장**으로 `character_versions`에서 `version_no`, `greeting`, `alternate_greetings`를 `current_version_id`로 읽는다 (새 문장 = 새 스냅샷이라 잠금을 기다리는 동안 커밋된 새 버전이 보인다). 버전을 1번 문장에 조인하면 발행을 기다린 뒤 재평가(EvalPlanQual)에서 행이 사라져 409가 404로 바뀐다 ([ADR-027](DECISIONS.md)과 같은 이유). `alternate_greetings`(jsonb)는 읽을 때 zod로 검증한다.
3. 버전 확인: `version_no`가 요청의 `characterVersionNo`와 다르면 `version_conflict`(409), 아무것도 쓰지 않는다.
4. 첫 인사 선택: `greetingIndex` 0 = `greeting`, i ≥ 1 = `alternate_greetings[i-1]`. 고정할 버전에 없으면 `greeting_out_of_range`(400).
5. 페르소나 잠금(`personaId`가 있을 때만): `SELECT id FROM personas WHERE id AND owner_id AND deleted_at IS NULL FOR SHARE` (단일 테이블). 0행이면 `persona_not_found`. `FOR KEY SHARE`는 soft delete `UPDATE`와 충돌하지 않으므로 쓰지 않는다 ([ADR-026](DECISIONS.md)). **잠금 순서는 항상 캐릭터 → 페르소나**이고 반대 순서로 잠그는 경로가 없어 데드락(40P01)이 없다.
6. `INSERT INTO chat_sessions`: `character_version_id` = 잠금 아래에서 읽은 `current_version_id`, `title` `''`, `last_active_at`/`created_at`은 기본값.
7. 첫 인사 메시지: 텍스트가 `trim()` 후 비어 있지 않으면 `messages`에 **원문 그대로** INSERT (`id` = `newMessageId()` UUIDv7, `parent_id` NULL, `role` assistant, `status` complete, `model_profile_id` NULL)한 뒤 `chat_sessions.active_leaf_id`를 그 메시지로 UPDATE한다 (`chat_sessions`↔`messages` 순환 FK가 모두 즉시 검사라 메시지가 먼저다). 비었으면 메시지도 없고 `active_leaf_id`는 `NULL`이다. `{{char}}`/`{{user}}`는 저장하지 않고 표시 시점에 치환한다 ([ADR-032](DECISIONS.md)).
8. 같은 트랜잭션에서 보이는 세션 레코드를 다시 읽어 반환한다 (`FOR SHARE` 덕분에 캐릭터는 아직 삭제되지 않았음이 보장된다).

오류 우선순위: `character_not_found` → `version_conflict` → `greeting_out_of_range` → `persona_not_found`. (모델 레지스트리 검증은 서비스에서 DB 접근 전에 먼저 한다, [API 명세](API.md#post-apisessions).)

**가시성 규칙 (모든 경로)**: 보이는 대화 = `chat_sessions.deleted_at IS NULL` + `owner_id` 일치 + 캐릭터가 삭제되지 않음. 목록·조회·메시지는 `characters`를 `deleted_at IS NULL` 조건으로 INNER JOIN하고, 수정·삭제 UPDATE는 `EXISTS(활성 캐릭터)`를 쓴다 (UPDATE에는 조인이 없고 EXISTS는 캐릭터 행을 잠그지 않는다). 페르소나는 LEFT JOIN에 `personas.deleted_at IS NULL`을 걸어 삭제된 페르소나는 `null`로 보인다 (방어적: 삭제 시 `persona_id`도 비워진다). 페르소나·캐릭터의 `sessionCount`도 같은 조건을 쓴다. 통합 테스트가 모든 경로를 검사한다.

- **수정 후 재조회**: `UPDATE ... RETURNING` 다음 문장은 새 스냅샷이므로 두 문장 사이에 캐릭터 soft delete가 커밋되면 대화가 보이지 않는다. 이때는 500이 아니라 `not_found`(404)로 돌려준다 (리뷰 후 수정).
- `PATCH`는 `title`/`model_profile_id`만 바꾸며 `last_active_at`을 건드리지 않는다.

**목록**

- 정렬: `ORDER BY last_active_at DESC NULLS LAST, id ASC`. 인덱스 `chat_sessions_owner_last_active_idx (owner_id, last_active_at DESC NULLS LAST) WHERE deleted_at IS NULL`의 순서와 맞춘 것이다 (drizzle `desc()`만 쓰면 `DESC`(= `NULLS FIRST`)가 되어 인덱스 순서를 쓰지 못한다. 열이 `NOT NULL`이라 결과는 같다). DB 리뷰 MEDIUM을 수정했고, SQL 텍스트와 EXPLAIN 계획(정렬을 끈 상태에서 Sort 노드 없음, 대조군은 Sort 남음)으로 검증한다 ([테스트 전략](TESTING.md)).
- `limit` 1~200 (기본 200). `characterId` 필터는 선택이며 캐릭터별 부분 인덱스는 없다 (목록이 커지면 후속 검토).
- 미리보기: 상관 서브쿼리 `(select left(content, 200) from messages where id = chat_sessions.active_leaf_id and session_id = chat_sessions.id)`. 리프가 다른 세션의 메시지면 무시한다. 원문이며 치환하지 않는다.

**활성 경로 (`listActivePath`)**: (a) 보이는 대화의 `active_leaf_id`를 읽는다 (없으면 `[]`). (b) 비공개 함수 `selectActivePath(executor, sessionId, leafId)`(I5에서 `getChatContextSource`와 공유하도록 추출)가 재귀 CTE로 리프에서 `parent_id`를 따라 루트까지 올라가 `depth DESC`(루트부터)로 반환한다. 원시 SQL(`db.execute`) 결과는 timestamptz가 문자열일 수 있어 행을 zod로 검증하며 변환한다.

- ~~`CYCLE id SET is_cycle USING visited` 절로 손상된 순환을 끊고 `NOT is_cycle`만 남긴다~~ 대체됨 (2026-11-30, I5 DB 리뷰 DB-1 MEDIUM): `CYCLE ... USING visited`는 모든 재귀 행에 조상 ID 배열을 저장하고 결과를 `ORDER BY depth DESC`를 위해 물질화하므로 시간·메모리가 O(n²)다 (로컬 PG 16, 내용 200자 사슬: 2,000개 약 223 ms / 약 77 MB 임시, 10,000개 약 5.6~9.8 s / 임시 약 1.9 GB).
- 현재: `bound AS MATERIALIZED (SELECT count(*) FROM messages WHERE session_id = ?)`로 세션의 메시지 수를 한 번만 세고, 재귀 항에 `WHERE path.depth + 1 < bound.message_count`를 둔다 (단순 경로는 세션의 메시지 수보다 길 수 없으므로 항상 끝난다). 손상된 순환이 있으면 같은 메시지가 여러 depth로 나오므로 `first_visit`(`DISTINCT ON (id) ... ORDER BY id, depth`)로 메시지마다 가장 작은 depth만 남긴 뒤 `ORDER BY depth DESC`로 정렬한다 (`CYCLE`과 같은 결과: 각 메시지를 한 번씩). 측정: 2,000개 사슬 229 ms → 8.6 ms, 10,000개 사슬 5,602 ms / 임시 약 1.9 GB → 62 ms / 임시 약 20 MB, 결과 md5 동일, 손상된 순환은 같은 5행. 기존 순환 테스트는 그대로 통과한다 (제목만 "CYCLE 절" 표현을 바꿈).

**알려진 한계·선택적 제약 (후속, [프로젝트 현황](PROJECT_STATUS.md#i4-후속-작업-i4-리뷰qa에서-도출))**: `greeting_index >= 0` CHECK 없음(API에서만 0~20 검증), `chat_sessions.active_leaf_id`가 같은 세션의 메시지인지 DB가 보장하지 않음(복합 FK `(id, active_leaf_id)` → `messages(session_id, id)` 검토), 캐릭터별 목록용 부분 인덱스 없음. 메시지 경로의 페이지네이션은 I6a에서 도입되었다 (`GET /api/sessions/:id/messages`, 아래 `### 메시지 목록 페이지네이션 (M1 I6a)`). 단 컨텍스트 읽기용 `selectActivePath`는 여전히 전체 경로다.

### 채팅 컨텍스트 읽기 (M1 I5)

마이그레이션·인덱스·잠금이 없는 **읽기 전용** 경로다. 저장소: `packages/db/src/repositories/sessions.ts`의 `getChatContextSource(owner, id): Promise<Result<ChatContextSourceRecord, SessionNotFound>>` ([ADR-034](DECISIONS.md)). 소비자는 I6이며, I5의 순수 함수 `buildChatContext`는 DB에 접근하지 않는다.

- **트랜잭션**: `db.transaction(fn, { isolationLevel: 'repeatable read', accessMode: 'read only' })`. 두 문장(세션 행 + 활성 경로)이 같은 스냅샷을 보고 읽기 전용이라 잠금이 없다. 통합 테스트가 실제 `BEGIN`에 `read only`와 `repeatable read`가 들어가는지(대조군 포함), 읽기 전용 트랜잭션이 쓰기를 거부하는지, 행의 `xmin`이 변하지 않는지, 두 문장 사이에 다른 연결이 커밋해도 활성 경로가 처음 스냅샷과 같은지(풀 프록시로 끼워 넣기)를 확인한다.
- **(a) 한 문장**: `chat_sessions` INNER JOIN `characters`(`activeCharacterJoin`) INNER JOIN `character_versions`(`pinnedVersionJoin`) LEFT JOIN `personas`(`activePersonaJoin`) WHERE `visibleSession(owner, id)`. 반환: 세션 ID, `modelProfileId`, `activeLeafId`, 캐릭터 `{ id, name }`(**현재** 이름, D7), **고정된** 버전 `{ id, versionNo, lang, systemPrompt, description, personality, scenario, exampleDialogs, postHistoryInstructions }`(이후 새 버전이 발행되어도 고정 버전 내용), 페르소나 `{ id, name, description }` 또는 `null`(없음·삭제됨). 보이지 않는 대화(삭제된 세션, 삭제된 캐릭터, 다른 소유자, 없는 ID)는 `not_found`.
- **읽기 시 검증**: `character_versions.lang`은 DB CHECK가 없는 text 열이므로([ADR-027](DECISIONS.md)) `CharacterLangSchema.parse`로, `example_dialogs`(jsonb)는 `z.array(z.string()).readonly()`로 다시 검증한다. 값이 잘못되면 `ZodError`를 던진다 (`not_found`가 아님). 통합 테스트: 손상된 `example_dialogs` 5종과 `lang` 3종은 새 버전 행을 넣고 세션을 가리키게 한 뒤 거부를 확인하고, 유효한 대조군과 풀 정리를 확인한다.
- **(b) 활성 경로**: `active_leaf_id`가 있으면 위 `selectActivePath`로 같은 스냅샷에서 읽는다. 결과는 `listActivePath`와 같다. **상한이 없다** (경로 전체).
- **비용**: 측정(로컬 PG, 통합 테스트): 10,000개 사슬에서 `listActivePath`와 `getChatContextSource` 모두 3000 ms 미만 단언 통과. 알려진 한계: 재귀 항이 전체 행(내용 포함)을 들고 다니고 `count(*)`가 세션의 모든 메시지를 훑는다 (DB 재검토 LOW). 최신순 키셋·제한 읽기와 ID만 재귀하는 방식은 M2/M4 후속이다 ([프로젝트 현황](PROJECT_STATUS.md#i5-후속-작업-i5-리뷰에서-도출)).
- **주의(I6) → I6a에서 구현됨**: 읽은 활성 경로는 스냅샷이므로 호출 시점과 추가 시점 사이에 낡을 수 있다. 전송 트랜잭션이 세션 행을 잠근 뒤 `active_leaf_id`와 `model_profile_id`를 컨텍스트 스냅샷의 값(`ChatContextSourceRecord.activeLeafId`)과 비교해 다르면 `leaf_changed`(409)로 거부한다 (`### 전송 트랜잭션 (M1 I6a)`). 컨텍스트 읽기 경로는 여전히 경로 전체를 읽는다 (상한 없음, M2/M4 후속).

### 채팅 스트리밍 스키마 (M1 I6a)

마이그레이션 `0004_chat_streaming` (drizzle-kit 생성, 직접 수정 없음, **expand 전용**: DROP 없음). 스키마 원본은 `packages/db/src/schema/chat.ts`. 결정 배경은 [ADR-035](DECISIONS.md), [ADR-036](DECISIONS.md).

- **`idempotency_keys`** (새 테이블, 27번째):
  - 컬럼: `owner_id uuid NOT NULL` → `users.id` ON DELETE CASCADE, `key text NOT NULL`, `session_id uuid NOT NULL` → `chat_sessions.id` ON DELETE CASCADE, `request_hash text NOT NULL`, `user_message_id uuid NOT NULL`, `assistant_message_id uuid NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`.
  - PK `idempotency_keys_pk (owner_id, key)`: 유니크 `(owner_id, key)`이며 선두 컬럼이 users FK cascade를 받친다.
  - CHECK `idempotency_keys_key_check`: `char_length(key) BETWEEN 8 AND 128`. CHECK `idempotency_keys_request_hash_check`: 소문자 sha256 hex(64자).
  - 인덱스 `idempotency_keys_session_id_idx (session_id)`: 세션 FK cascade용.
  - **`messages`로의 FK는 없다**: 행을 메시지보다 먼저 같은 트랜잭션에서 넣으므로 즉시 검사 FK가 실패한다. id는 구성상 일치한다. M2의 메시지 물리 삭제 때 오래된 id가 남을 수 있어(재전송 응답의 id로 스트림이 404, 웹이 목록을 새로 읽음) M2에서 재검토한다.
  - `request_hash = sha256hex(JSON.stringify(['send-message:v1', sessionId, content]))` (앱이 계산). 키 값 자체는 로그에 남기지 않는다.
  - TTL·정리가 없다 (M1). 세션·사용자 **물리** 삭제 때만 cascade되고 soft delete된 세션의 행은 남는다. 정리 작업은 후속 ([프로젝트 현황](PROJECT_STATUS.md#i6a-후속-작업)).
- **`messages.error_code text`** (nullable): 실패 사유가 새로고침 뒤에도 남도록 한다. 값은 `GENERATION_ERROR_CODES` 5종(`ollama_unavailable`, `model_not_installed`, `timeout`, `interrupted`, `internal`).
  - CHECK `messages_error_code_check`: 값이 위 5종 중 하나 (NULL 허용).
  - CHECK `messages_error_code_status_check`: `error_code IS NULL OR status = 'failed'`.
- **`messages.finish_reason`에 CHECK 추가** (컬럼은 M0부터 있었고 CHECK가 없었다. I6a DB 리뷰 DB-1):
  - CHECK `messages_finish_reason_check`: `finish_reason IN ('stop', 'length')` (NULL 허용).
  - CHECK `messages_finish_reason_status_check`: `finish_reason IS NULL OR status = 'complete'`. **I7이 `cancelled` 부분 저장에 `finish_reason`을 쓰려면 이 CHECK를 완화해야 한다** ([프로젝트 현황](PROJECT_STATUS.md#i6a-후속-작업)).
  - 이유: 읽기 경로가 `finish_reason`을 zod로 엄격 검증하므로 범위 밖 값 하나가 그 세션의 `GET messages`와 `POST send`를 500으로 만들 수 있었다.
- **부분 인덱스 `messages_streaming_idx (id) WHERE status = 'streaming'`**: 부팅 스윕(`UPDATE ... WHERE status = 'streaming'`)이 전체 `messages`를 훑지 않게 한다. 통합 테스트가 계획에서 이 인덱스가 쓰이는지 확인한다. 부수 효과: `streaming` → `complete` UPDATE가 HOT 업데이트 대상에서 빠진다 (무시할 수준).
- **미리보기**: `lastMessagePreview`는 `nullif(left(content, 200), '')`가 되었다. 비어 있는 `streaming`/`failed` 리프는 미리보기 줄이 없다 (`null`).

**라이브 데이터 전략**: `ADD COLUMN`(NULL 허용, 기본값 없음)은 메타데이터만 바꾼다. CHECK 4개는 `ACCESS EXCLUSIVE` 아래에서 기존 행을 훑어 검증하며 기존 모든 행은 `error_code` NULL이고 `finish_reason`은 `complete` 행에만 `stop`/`length`(또는 NULL)이어야 한다. 부분 인덱스는 트랜잭션 안에서 만들어져 쓰기를 막는다. 측정(DB 리뷰): 메시지 21만 건에서 약 0.23초. 로컬 규모에서 문제 없다. **`make migrate`는 api를 중지한 상태에서 실행한다** ([로컬 실행 가이드](design/RUNBOOK.md)). 기존 데이터가 있는 DB에 `0004`를 적용하는 업그레이드 통합 테스트(`migrations-upgrade.int.test.ts`)가 `complete`/`failed`/`streaming` 행이 변하지 않고 CHECK 6개가 모두 `convalidated = true`임을 확인한다.

**앱 롤백**: expand 전용이므로 이전 앱 버전은 `0004` 스키마에서 그대로 동작한다 (`error_code`를 쓰지 않고 새 테이블은 쓰이지 않음). 앱 롤백에 스키마 롤백은 필요 없다.

### 전송 트랜잭션 (M1 I6a)

`ChatRepository.sendMessage` (`packages/db/src/repositories/chat.ts`, `READ COMMITTED`, drizzle 빌더). **잠금 순서는 항상 `chat_sessions` 행 → `messages` 행(낡은 리프) → `idempotency_keys` 유니크 항목 → 새 `messages` 행**이며 이 순서를 어기는 경로가 없어 데드락(40P01)이 없다. 러너의 완료·실패 쓰기는 자기 메시지 행만 잠그고 세션 `PATCH`/`DELETE`는 세션 행만 잠근다.

1. **세션 행 잠금**: `SELECT active_leaf_id, model_profile_id FROM chat_sessions WHERE id AND owner_id AND deleted_at IS NULL AND EXISTS(활성 캐릭터) FOR NO KEY UPDATE`. 0행이면 `not_found`. 같은 세션의 다른 전송·수정·삭제와 직렬화된다.
2. **멱등 키 조회**(새 문장 = 새 스냅샷): `SELECT session_id, request_hash, user_message_id, assistant_message_id FROM idempotency_keys WHERE owner_id AND key`. 같은 세션·같은 해시면 `replayed`, 아니면 `key_reused` (쓰기 없음).
3. **리프 상태**(리프가 있을 때): `SELECT id, status FROM messages WHERE id = $leaf AND session_id`. `streaming`이고 `isGenerationLive(leaf)`면 `generation_in_progress`. `streaming`인데 살아 있는 생성이 없으면 정리 `UPDATE messages SET status='failed', error_code='interrupted' WHERE id AND session_id AND status='streaming'`.
4. **재검증**: 잠금 아래의 `active_leaf_id`/`model_profile_id`가 컨텍스트 스냅샷의 기대값과 다르면 `leaf_changed`를 `Result`로 돌려준다 (트랜잭션은 커밋되며 쓰일 수 있는 것은 위 3의 정리뿐). 낡은 부모 아래 삽입이 없다.
5. **키 선점**: `INSERT INTO idempotency_keys ... ON CONFLICT (owner_id, key) DO NOTHING RETURNING key`. 0행이면(다른 세션의 같은 키가 방금 커밋) 2를 다시 읽어 `replayed` 또는 `key_reused`.
6. **쓰기**: 사용자 메시지(`user`, `complete`, 부모 = 리프 또는 NULL, `model_profile_id` NULL) → 조수 메시지(`assistant`, `streaming`, `''`, 부모 = 사용자 메시지, `model_profile_id` = 기대 모델) → `UPDATE chat_sessions SET active_leaf_id = $assistant, last_active_at = now()`. 반환 `created`.

동시성 결과: 같은 키 20개 동시 → 행 한 벌(`created` 1 + `replayed` 19). 다른 키 둘 → `created` + `generation_in_progress`. 같은 키·다른 세션 → 직렬화 후 하나만 `created`, 나머지 `key_reused`. 5xx·40P01 없음 (통합 테스트가 확인). `registry.reserve(assistantMessageId)`가 트랜잭션 **전에** 호출되어, 방금 커밋된 `streaming` 리프를 다른 요청이 죽은 행으로 오판하지 않는다.

**완료**: `UPDATE messages SET status='complete', content, prompt_tokens, completion_tokens, finish_reason WHERE id AND session_id AND status='streaming' RETURNING id` (세션 잠금 없음, `status='streaming'` 조건으로 스윕된 행을 되살리지 않음). **실패**: `UPDATE messages SET status='failed', content = <부분>, error_code WHERE id AND session_id AND status='streaming'`. 부분 내용 저장이 실패하면 내용 `''`로 한 번 더 시도한다 (행이 `streaming`으로 남지 않게). 제공자가 낸 NUL은 러너가 **제거**하여 스트림 텍스트와 DB `content`가 같다 (PostgreSQL text는 NUL을 저장하지 못한다).

**부팅 스윕**: `UPDATE messages SET status='failed', error_code='interrupted' WHERE status='streaming'` (`messages_streaming_idx` 사용, listen 전, `rowCount`를 `{count}`로 로그). DB 오류는 치명적이지 않다.

**한계**: 토큰은 메모리에만 있으므로 충돌 시 부분 응답은 사라지고 행은 빈 내용의 `failed`/`interrupted`가 된다. `idempotency_keys`와 메시지 사이에 FK가 없다 (위).

### 메시지 목록 페이지네이션 (M1 I6a)

`SessionRepository.listActivePath(owner, id, { before?, limit })` → `Result<{ items, nextBefore }, SessionNotFound | MessageNotOnActivePath>`. 하나의 `REPEATABLE READ` 읽기 전용 트랜잭션이다 (I5의 `getChatContextSource`와 같은 격리 방식).

- (a) 보이는 세션의 `active_leaf_id`를 읽는다 (기존 조인). 세션이 없으면 `not_found`, 리프가 NULL이면 빈 페이지(`before`가 주어졌으면 `before_not_on_path`).
- (b) `before`가 있을 때만 `locateOnActivePath`: 리프에서 `before`까지 **id·parent_id만** 걷는 재귀 CTE로 활성 경로 위에 있는지 확인한다. `bound`(`MATERIALIZED`, 세션 메시지 수 `count(*)`)로 손상된 순환을 끊고 `WHERE locate.id <> $before AND depth + 1 < n`으로 `before`에서 멈춘다. 0행이면 `before_not_on_path`(400), `before`의 부모가 NULL이면 빈 페이지, 아니면 시작점 = `before.parent_id`.
- (c) `selectPathPage`: 시작점(리프 또는 `before.parent_id`)에서 `parent_id`를 따라 **`WHERE page.depth < $limit`로 최대 `limit + 1`행**만 걷는다 (`count(*)` 없음). `first_visit`(`DISTINCT ON (id) ... ORDER BY id, depth`)로 손상 순환의 중복을 거르고 `depth ASC`(최신부터)로 정렬한다.
- 앱 쪽: `rows.length > limit`이면 `items = rows.slice(0, limit).reverse()`, `nextBefore = items[0].id`. 아니면 `items = rows.reverse()`, `nextBefore = null`.
- **비용**: 기본 페이지는 O(limit). `before`가 있으면 확인 단계가 리프에서 `before`까지의 **거리 O(distance)**다 (클라이언트가 이미 읽어 온 메시지 수 이내). 측정: 10,000개 사슬에서 가장 깊은 `before`가 약 38 ms (DB 리뷰), 50쪽 전체 커서 순회에서 각 쪽 3000 ms 미만 단언 통과. **100,000개 메시지 규모를 넘으면 재검토**한다 (깊이 컬럼 도입 또는 선형 세션에서 검증 생략, [프로젝트 현황](PROJECT_STATUS.md#i6a-후속-작업)). 테스트가 SQL 텍스트에 `count(*)`가 (`before` 없을 때) 없고 (`before` 있을 때) 하나만 있음을 확인한다.
- `selectActivePath`(전체 경로, `getChatContextSource` 전용)는 그대로이며 `finish_reason`, `error_code` 컬럼만 늘었다.

### 로컬 DB 리셋 (M0 보강 이후 1회 필요)

`0001_init`이 초기 M0 구현 이후 재작성되었으므로 그 이전 `0001`을 적용한 로컬 볼륨은 한 번 초기화한다: `docker compose down -v` 또는 `docker volume rm lcc_pgdata`, 이후 `make up && make migrate && make seed && make topics`. 사용자 데이터가 없는 사전 릴리스 단계라 가능한 방식이다 ([ADR-019](DECISIONS.md), M1 I2의 `0003` 도입으로 `0001` 재생성 정책은 종료됨).

### 마이그레이션 운영 지침

- **M0 롤백**: Drizzle에는 down 마이그레이션이 없다. 사용자 데이터가 없는 동안에는 `docker compose down -v`(볼륨 파괴)로 초기화하거나 전방 수정(forward-fix) 마이그레이션을 쓴다. `make down`은 `-v`를 쓰지 않는다. 마이그레이터는 대기 중인 마이그레이션을 한 트랜잭션에서 실행하므로 실패 시 전부 롤백된다.
- **앱은 부팅 시 자동 마이그레이션하지 않는다**. `make migrate`(`runMigrations`)만 적용한다.
- **`0001` 재생성 정책 종료 (M1 I2)**: `0003`부터 전방 전용(forward-only)이다. 이미 적용된 마이그레이션은 수정·재생성하지 않는다 ([ADR-019](DECISIONS.md) 종료).
- **`0003` 수동 롤백 메모**: Drizzle에는 down이 없다. 수동으로 되돌리려면 CHECK `personas_deleted_not_default_check`와 인덱스 `personas_owner_created_idx`를 삭제하고 `deleted_at` 컬럼을 삭제한다. 단, 컬럼을 삭제하면 soft delete된 페르소나가 **되살아난다 (모두 `is_default=false`인 비기본 페르소나로)**. 필요하면 먼저 `DELETE FROM personas WHERE deleted_at IS NOT NULL`로 정리한다. soft delete 때 `NULL`로 바뀐 `chat_sessions.persona_id`는 복구되지 않는다.
- **`0004` 수동 롤백 메모 (M1 I6a)**: Drizzle에는 down이 없고 앱 롤백에는 필요 없다. 수동으로 되돌리려면 (앱을 멈춘 뒤) 다음 객체를 전부 삭제한다: `DROP TABLE idempotency_keys`(PK·CHECK 2개·FK 2개·`idempotency_keys_session_id_idx` 포함), `messages`의 CHECK `messages_finish_reason_check`, `messages_finish_reason_status_check`, `messages_error_code_check`, `messages_error_code_status_check`, 인덱스 `messages_streaming_idx`, 컬럼 `messages.error_code`. 되돌리면 실패 사유(`error_code`)와 멱등 키 기록이 사라져 같은 키 재전송이 새 전송으로 처리된다. `finish_reason` 값은 지우지 않으므로 CHECK만 없어진다.
- **drift 검사**: `make db-drift`가 임시 복사본에서 `drizzle-kit check`와 `generate </dev/null`을 실행해 스키마(dist)와 커밋된 마이그레이션이 어긋나면 실패한다.
- **생성 절차**: `drizzle-kit generate`는 빌드된 JS(`dist/schema/index.js`)를 읽는다 (`drizzle.config.ts`의 `schema`). 따라서 `pnpm build` 후 실행. 확장은 `--custom`으로 먼저. 생성된 SQL을 직접 고치지 말고 스키마를 고쳐 재생성(스냅샷 일치).
- **라이브 데이터 마이그레이션**은 expand → migrate → contract 순서로 한다.
- 대용량 테이블 인덱스(예: HNSW)는 `CREATE INDEX CONCURRENTLY`가 필요하며 drizzle의 트랜잭션 밖에서 실행하는 커스텀 방식으로 한다 (`maintenance_work_mem` 조정).
- 제약 추가(CHECK/FK)는 `NOT VALID`로 추가 후 `VALIDATE CONSTRAINT`, DDL에는 `lock_timeout`을 설정한다.
- M4 HNSW 필터 검색 지침과 M2/M3 outbox·`processed_events` 메모는 DB 리뷰어 가이드를 따른다 ([프로젝트 현황](PROJECT_STATUS.md)).

## 마이그레이션 이력

| 날짜 | 파일 | 변경 내용 | 롤백 가능 |
|---|---|---|---|
| 2026-11-29 | `packages/db/migrations/0000_extensions.sql` | `CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pg_trgm;` (custom 마이그레이션) | 불가 (Drizzle는 down 없음. 전방 수정 또는 로컬 볼륨 초기화) |
| 2026-11-29 | `packages/db/migrations/0001_init.sql` | 26개 테이블, FK(`ALTER TABLE`로 후행), CHECK 기반 enum, HNSW/GIN/부분/유니크 인덱스 일체. **M0 보강에서 재생성됨** (FK 지원 인덱스, `messages_session_id_id_uq` + 복합 FK `messages_session_parent_fk`, `blob_variants_distinct_check`). 초기 M0 시점 버전과 다르므로 기존 볼륨은 리셋 필요 | 불가 (동일) |
| 2026-11-29 | `packages/db/migrations/0002_character_versions_guard.sql` | 커스텀: `character_versions` BEFORE UPDATE OR DELETE 가드 트리거(`public.character_versions_guard()`). UPDATE와 단독 DELETE는 SQLSTATE `23000`으로 거부, 캐릭터 삭제 cascade는 허용 | 가능 (`DROP TRIGGER`/`DROP FUNCTION`을 전방 마이그레이션으로 실행. Drizzle down은 없음) |
| 2026-11-29 | `packages/db/migrations/0003_personas_soft_delete.sql` | `personas.deleted_at` 컬럼, 부분 인덱스 `personas_owner_created_idx (owner_id, created_at, id) WHERE deleted_at IS NULL`, CHECK `personas_deleted_not_default_check`. `personas_owner_default_uq`는 유지. drizzle-kit 생성 (직접 수정 없음) | 부분 가능 (수동 롤백 가능하나 soft delete된 페르소나가 비기본으로 되살아남. Drizzle down은 없음, 위 롤백 메모 참고) |
| 2026-11-30 | `packages/db/migrations/0004_chat_streaming.sql` | `idempotency_keys` 테이블(PK `(owner_id, key)`, CHECK 2개, FK 2개 cascade, `idempotency_keys_session_id_idx`), `messages.error_code` 컬럼, `messages`의 CHECK 4개(`messages_error_code_check`, `messages_error_code_status_check`, `messages_finish_reason_check`, `messages_finish_reason_status_check`), 부분 인덱스 `messages_streaming_idx`. drizzle-kit 생성 (직접 수정 없음), expand 전용 | 부분 가능 (수동 롤백 가능하나 실패 사유·멱등 키 기록이 사라짐. Drizzle down은 없음, 위 `0004` 롤백 메모 참고) |

M1 I6a(채팅 스트리밍)는 `0004`를 추가했다. M1 I3(캐릭터 CRUD), M1 I4(세션·모델), M1 I5(컨텍스트 빌더)는 마이그레이션을 추가하지 않았다 (위 `### 캐릭터 버전 발행 (M1 I3)`, `### 세션 생성·조회 (M1 I4)`, `### 채팅 컨텍스트 읽기 (M1 I5)`).
