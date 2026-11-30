# 로컬 실행 가이드

최종 수정: 2026-11-29

> **M0 보강 이후 1회 리셋 필요**: `0001_init`이 초기 M0 구현 이후 재작성되었다. 그 이전에 마이그레이션한 로컬 DB 볼륨이 있으면 `docker compose down -v` 또는 `docker volume rm lcc_pgdata` 후 `make up && make migrate && make seed && make topics`를 다시 실행한다 (로컬 데이터가 삭제된다). 처음 설정하는 경우는 해당 없음.

> M0 보강까지 반영한 구현 기준이다. 아래 절차의 개별 단계는 M0 구현·검증 과정에서 사용되었으며, `make test`는 통과했다 (2026-11-29). `make setup` 전체 실행 결과는 이 기록에서 별도로 확인하지 못했다.

## 사전 요건

Node.js 24.x, pnpm 11.x, Docker Desktop(docker compose v2), uv, Ollama (호스트 실행). `make check-prereqs`가 확인한다. Docker Desktop 메모리는 약 4GB이므로 다른 컨테이너가 많으면 테스트·compose가 메모리 부족을 겪을 수 있다.

## 최초 실행 절차

```bash
make setup     # (참고: .env.example의 DB 사용자·비밀번호는 example_user/example_password 같은 예시 값이며 로컬 전용이다)
               # 의존성 설치(frozen lockfile), .env 생성(없을 때만), ollama pull(qwen3:8b, bge-m3, 없을 때만),
               # uv sync --locked (tools/image-gen, SKIP_IMAGE_GEN=1이면 생략), pnpm build,
               # make tokenizers (Qwen/Qwen3-8B 토크나이저 파일 다운로드, SKIP_TOKENIZERS=1이면 생략), lefthook 설치
make up        # docker compose up -d --wait (postgres, kafka가 healthy가 될 때까지 대기. kafka-ui는 띄우지 않음)
make migrate   # 마이그레이션 적용 (멱등). M1 I2의 0003(personas.deleted_at 등)도 이 명령으로 적용한다
make seed      # local 사용자 시드 (멱등)
make topics    # Kafka 토픽 28개 생성 (멱등, 이미 있으면 0개 생성)
make dev       # up -> build -> tsc watch + api + worker + web
```

- `make dev`는 내부에서 `make up`과 `pnpm build`를 먼저 실행하므로 인프라가 이미 떠 있으면 바로 실행해도 된다.
- Ctrl-C로 `concurrently -k`가 네 프로세스를 모두 종료한다.
- 접속 (기본 포트): web `http://127.0.0.1:5173` (홈), 상태 화면 `http://127.0.0.1:5173/status` (M1 PR1부터 상태 화면은 `/status`), api 헬스 `http://127.0.0.1:3000/api/health` (web 프록시 경유도 가능: `http://127.0.0.1:5173/api/health`), kafka-ui는 선택 사항이며 `make kafka-ui` 후 `http://127.0.0.1:18080`.
- api는 Host 헤더 허용 목록을 적용한다: 브라우저는 `http://127.0.0.1:5173` 또는 `http://localhost:5173`으로 접속한다. 그 외 Host(예: LAN IP, 임의 도메인)로 api를 직접 호출하면 421 `MISDIRECTED_REQUEST`. `API_PORT`/`WEB_DEV_PORT`를 바꾸면 api 허용 목록과 Vite dev 서버 포트·프록시 대상이 함께 바뀐다 (`apps/web/vite.config.ts`가 루트 `.env`와 `process.env`에서 같은 값을 읽는다). `API_HOST`를 루프백이 아닌 값으로 두면 api가 경고를 남긴다.
- Ollama가 꺼져 있으면 api는 계속 동작하며 헬스가 `degraded`로 표시된다. `make check-prereqs`는 Ollama 서버 실행 여부도 확인하며, 꺼져 있으면 `make setup`의 `ollama pull`은 실패한다.

## 토크나이저 파일 (M1 I3)

캐릭터 편집기의 토큰 추정은 서버가 로컬 토크나이저 파일로 계산한다 ([ADR-029](../DECISIONS.md)).

- `make tokenizers`: 기본 chat 프로필(`config/models.yaml`)의 토크나이저를 `TOKENIZER_CACHE_DIR`(기본 `./.cache/tokenizers`, gitignore)에 받는다. 고정 리비전의 URL에서 받아 sha256과 크기를 검증하고, 이미 올바른 파일은 다시 받지 않는다. `make setup`이 자동으로 실행하며 `SKIP_TOKENIZERS=1 make setup`으로 생략할 수 있다. 접근 승인이 필요한 모델은 `HF_TOKEN`이 있을 때만 받는다 (현재 매니페스트에는 없음).
- 파일이 없거나 검증에 실패하면 api는 부팅 시 `tokenizer files unavailable; using heuristic token estimate (run make tokenizers)` 경고를 한 번 남기고 휴리스틱 추정을 쓴다. UI에는 "(대략적인 추정)"으로 표시된다.
- 로드 시간은 부팅 시 약 0.2초, 프로세스 메모리는 약 350 MB 늘어난다 (참고/검증 환경 측정).

## 채팅 스트리밍 운영 (M1 I6a)

- **마이그레이션 `0004_chat_streaming`**: `make migrate`를 **api를 중지한 상태에서** 실행한다. 새 테이블·컬럼·부분 인덱스·`messages` CHECK 4개를 만들며 CHECK와 인덱스 생성이 `messages`에 잠금을 건다 (메시지 21만 건에서 약 0.23초, 약 100만 건당 1초 수준으로 추정). expand 전용이라 이전 앱 버전은 그대로 동작하고 앱 롤백에 스키마 롤백은 필요 없다. 수동 되돌리기는 [데이터 모델](../DATA_MODEL.md#마이그레이션-운영-지침)의 `0004` 롤백 메모.
- **환경 변수** (`.env.example`, 모두 선택): `GENERATION_START_TIMEOUT_MS`(기본 120000, 첫 토큰까지), `GENERATION_IDLE_TIMEOUT_MS`(기본 60000, 토큰 사이), `SSE_HEARTBEAT_INTERVAL_MS`(기본 15000). 두 타임아웃의 최댓값은 300000이다 (Node HTTP 클라이언트의 300초 기본 제한). 큰 모델의 콜드 로드가 오래 걸리거나 Ollama 대기열(`OLLAMA_NUM_PARALLEL=1`)에서 기다리면 `timeout` 실패가 나므로 필요하면 `GENERATION_START_TIMEOUT_MS`를 늘린다.
- **재시작과 `interrupted`**: 응답 토큰은 api 프로세스 메모리에만 있다. api가 생성 중에 종료·충돌하면 그 응답은 `failed` + `interrupted`("서버가 다시 시작되어 응답이 중단되었습니다.")로 바뀌고 부분 내용은 사라진다 (정상 종료 시에는 최대 3초 동안 부분 내용을 저장한다). 다음 시작의 부팅 스윕(`orphaned generations swept` 로그, `{count}`)이 `streaming`으로 남은 행을 정리하며, 정리가 실패해도(DB 다운 등) 다음 전송이 같은 정리를 한다.
- **단일 api 인스턴스**: 스트림 버퍼와 생성 목록이 프로세스 로컬이다. 같은 DB에 api를 둘 이상 띄우지 않는다 (스트림이 404가 되고 부팅 스윕이 다른 프로세스의 살아 있는 응답을 `interrupted`로 바꾼다).
- **종료**: SIGTERM/SIGINT 후 새 전송·구독은 503, 실행 중 생성은 중단·저장되고 SSE 연결이 닫힌다. 10초 강제 종료 안에 끝난다.
- **로그**: 생성마다 `generation finished` 한 줄(숫자·ID·결과 코드만)을 확인한다. 메시지·프롬프트 내용과 `Idempotency-Key` 값은 로그에 없다.
- **`curl`로 보내기**: 변경 요청 가드를 위해 `Origin`이 필요하고 `Idempotency-Key` 헤더(8~128자)가 필수다 ([API 명세](../API.md#post-apisessionsidmessages)). SSE는 `curl -N http://127.0.0.1:3000/api/generations/<generation-id>/stream`(`Host`가 허용 목록 안이어야 한다).

## API 직접 호출 (`curl`)

`GET` 요청(예: `/api/health`, `/api/personas`, `/api/characters`)은 헤더 없이 호출할 수 있다. `POST`/`PUT`/`PATCH`/`DELETE`는 변경 요청 가드(CSRF 방어, M1 I2)가 `Origin` 없는 요청을 거부하므로 `Origin: http://127.0.0.1:<WEB_DEV_PORT>`(기본 포트 5173)를 직접 붙인다. 본문이 있으면 `Content-Type: application/json`, 본문이 없는 `DELETE`는 `Content-Type`을 보내지 않는다 (규칙과 예시는 [API 명세](../API.md#변경-요청-가드-m1-i2), [ADR-024](../DECISIONS.md)).

```bash
curl -i -X POST http://127.0.0.1:3000/api/personas \
  -H 'Origin: http://127.0.0.1:<WEB_DEV_PORT>' -H 'Content-Type: application/json' \
  -d '{"name":"예시 페르소나"}'
```

## 검증 명령

```bash
make typecheck   # tsc -b + 패키지별 typecheck + 루트 tsconfig
make lint        # eslint . --max-warnings 0
make test        # typecheck -> lint -> vitest run (단위, 타입, 통합, dist 스모크)
make test-unit   # 통합(*.int.test.ts) 제외
make db-drift    # 스키마(dist)와 커밋된 마이그레이션 차이 검사 (임시 복사본에서 drizzle-kit check + generate, 차이가 있으면 실패)
make e2e         # M1 이후 Playwright 예정, 현재 안내만 출력
make image-test PROMPT="anime girl avatar"   # 선택, 무거움 (아래)
```

통합 테스트는 testcontainers로 별도 Postgres/Kafka 컨테이너를 띄우므로 compose 스택과 무관하다 (실제 Ollama도 사용하지 않고 스텁 사용). 다만 메모리를 쓰므로 필요하면 `make down`으로 compose 스택을 내려 여유를 확보한다.

## 인프라 운영

- kafka-ui 기동: `make kafka-ui` (compose 프로필 `tools`, `restart: "no"`, 인증 없음, `127.0.0.1:18080`). 사용 후 `make down`으로 함께 중지된다 ([ADR-017](../DECISIONS.md)).
- **`docker compose down -v`는 페르소나를 포함한 모든 로컬 DB 데이터를 삭제한다** (soft delete된 행 포함). 이후 `make up && make migrate && make seed && make topics`로 다시 구성한다.
- 중지: `make down` (`docker compose --profile tools down`, 볼륨 유지). 데이터까지 지우려면 `docker compose down -v`를 수동으로 실행한다 (로컬 DB·Kafka 데이터 삭제, 의도적일 때만).
- 컨테이너 이름: `lcc-postgres-1`, `lcc-kafka-1`, `lcc-kafka-ui-1`. 모든 포트는 `127.0.0.1` 바인딩.
- 메모리 제한: postgres 512m, kafka 1g (JVM 힙 `-Xmx512m`), kafka-ui 512m (`-Xmx256m`).
- 컨테이너 `lcc-kafka-ui-1`은 `make kafka-ui`를 실행했을 때만 존재한다.
- 이미 초기화된 Postgres 볼륨은 최초 초기화 때의 `POSTGRES_USER`/`POSTGRES_PASSWORD`를 유지한다. 기존 볼륨이 있으면 기존 `.env`의 사용자·비밀번호를 그대로 유지한다. `.env.example`의 예시 값(`example_user`/`example_password`)으로 바꾸려면 `docker compose down -v`(로컬 DB·Kafka 데이터 삭제)로 재초기화한다. `DATABASE_URL`의 사용자·비밀번호는 항상 `POSTGRES_*`와 일치해야 한다.
- DB 초기화가 필요하면 위 `down -v` (또는 `docker volume rm lcc_pgdata`) 후 `make up && make migrate && make seed && make topics` ([마이그레이션 운영 지침](../DATA_MODEL.md)).

## 이미지 생성 수동 테스트 (`make image-test`)

- `PROMPT`는 환경 변수로만 전달한다 (비어 있지 않음, 2000자 이하, NUL 불가). 값이 없으면 사용법을 출력하고 비정상 종료한다. venv가 없으면 `make setup`을 안내한다.
- `tools/image-gen/.venv`의 mflux 실행 파일을 인자 배열로 spawn한다 (셸 미사용, 타임아웃 후 SIGTERM, 5초 뒤 SIGKILL). 결과 PNG는 `data/tmp/`에 쓴다.
- 최초 실행은 모델을 약 17GB 내려받고 약 8GB RAM을 쓴다. 채팅과 동시에 실행하지 않는다.
- Makefile은 `override PROMPT := $(value PROMPT)`와 `export PROMPT`로 값을 make 확장 없이 그대로 환경 변수로 전달하고, CLI에는 `--prompt=<값>` 단일 argv로 넘긴다 (M0 보강으로 `$(shell ...)` 확장 문제 해소).

## 포트

| 대상 | 포트 |
|---|---|
| Postgres | 15432 |
| Kafka (호스트 리스너) | 19092 |
| kafka-ui (선택, `make kafka-ui`) | 18080 |
| api | 3000 |
| web | 5173 |
| Ollama | 11434 |

위 값은 기본값이다. 기본 호스트 포트(15432, 19092, 18080, 3000, 5173)는 흔한 기본값(5432, 9092, 8080)과의 충돌을 피하려고 고른 것이다. Ollama를 제외한 모든 호스트 포트는 `.env`로 바꿀 수 있다 (Ollama 접속 주소는 `OLLAMA_BASE_URL`, Ollama 자체 포트는 호스트의 `OLLAMA_HOST`로 정한다).

| 환경 변수 | 대상 | 기본값 |
|---|---|---|
| `POSTGRES_HOST_PORT` | Postgres | 15432 |
| `KAFKA_HOST_PORT` | Kafka (광고 주소 포함) | 19092 |
| `KAFKA_UI_HOST_PORT` | kafka-ui | 18080 |
| `API_PORT` / `API_HOST` | api (web dev 프록시 대상) | 3000 / `127.0.0.1` |
| `WEB_DEV_PORT` | web dev | 5173 |
| `WEB_PREVIEW_PORT` | `vite preview` | 4173 |

- 컨테이너 바인드 주소는 `127.0.0.1`로 고정이며 환경 변수로 바꿀 수 없다 (보안).
- 포트를 바꾸면 `DATABASE_URL`의 포트는 `POSTGRES_HOST_PORT`와, `KAFKA_BROKERS`의 포트는 `KAFKA_HOST_PORT`와 함께 맞춰야 한다.
- web 설정(`apps/web/vite.config.ts`)은 저장소 루트 `.env`와 `process.env`(우선)만 읽는다. 빈 값은 미설정으로 취급하며 `.env.local`, `.env.[mode]`는 읽지 않는다. 헬퍼는 `apps/web/vite.env.ts`.
- `API_HOST`가 와일드카드이거나 루프백이 아니면 프록시 대상은 `127.0.0.1`, `::1`이면 `[::1]`이다.
- `vite preview`(`WEB_PREVIEW_PORT`, 기본 4173)에서는 `/api`가 지원되지 않는다 (api 허용 목록에 preview 포트가 없어 421). `changeOrigin`이나 `allowedHosts`로 우회하지 않는다.
- kafka-ui는 인증이 없고 읽기 전용(`KAFKA_CLUSTERS_0_READONLY: "true"`)이다. 사용 후 `make down`으로 중지한다.

docker compose 프로젝트 이름: `lcc` ([ADR-009](../DECISIONS.md), [ADR-020](../DECISIONS.md)).

## Ollama 권장 설정

`OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0`, `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_MAX_LOADED_MODELS=2`, `OLLAMA_KEEP_ALIVE=30m`.

## 메모리 예산 (참고/검증 환경: 16GB)

| 항목 | 메모리 |
|---|---|
| qwen3:8b + KV | 약 6.4GB |
| bge-m3 | 1.2GB |
| Kafka | 0.8GB |
| Postgres | 0.3GB |
| Node | 0.5GB |
| 리랭커 (켤 때) | 0.6GB |
| 합계 | 약 9~10GB |

이미지 생성 시 독점 (프로세스 약 8GB, exclusive lease로 Ollama 모델 언로드).

## 백업/복원

`make backup` (pg_dump + `data/blobs` 동시), `make restore`. 저장 위치 `data/backups/`.

## 문제 대응 메모

- `node_modules`가 lockfile과 어긋나면 `pnpm run`이 경고를 낸다 (`verifyDepsBeforeRun: warn`, 자동 설치하지 않음). 명시적으로 `pnpm install`을 실행한다.
- worker는 Postgres/Kafka에 연결하지 못하면 약 10~15초 안에 종료 코드 1로 끝난다 (Kafka 도달 불가 시 약 10.8초). 먼저 `make up`을 확인한다.
- 환경 변수·YAML 설정 오류는 변수/경로 이름만 출력되며 종료 코드 1이다 (값은 출력되지 않는다).
- Kafka는 `127.0.0.1:19092`(기본값, `KAFKA_HOST_PORT`)로 접속한다 (`localhost`는 IPv6 `::1`을 먼저 시도할 수 있어 사용하지 않는다).
- 대화에서 "다른 창에서 응답을 만들고 있습니다"(409 `GENERATION_IN_PROGRESS`)가 계속 나오면 그 대화의 마지막 조수 메시지가 `streaming`인 채 남은 경우다. 살아 있는 생성이 없으면 다음 전송이 자동으로 `failed`로 정리하며, api를 재시작해도 부팅 스윕이 정리한다.
- 헬스 체크에서 Kafka가 처음에 `TIMEOUT`으로 `down`이어도 브로커가 올라오면 api 재시작 없이 복구된다.

- 메모리 부족 시 Kafka를 Redpanda로 대체 가능 (코드 변경 없음).
- 미설치 모델은 UI에서 비활성 표시되며 `ollama pull` 안내가 나온다.
- Kafka consumer lag는 `make kafka-ui` 후 kafka-ui (`http://localhost:18080`)에서 확인.
- api 요청이 421 `MISDIRECTED_REQUEST`이면 Host 헤더가 허용 목록 밖이다. `127.0.0.1`/`localhost`와 `API_PORT`/`WEB_DEV_PORT` 조합으로 접속했는지 확인한다.
- worker는 start 중 종료 신호를 받으면 시작을 중단하고 종료 코드 0으로 끝난다 (`worker failed to start` 로그 없음).
- DB 연결에 `statement_timeout`(30초)/`idle_in_transaction_session_timeout`(60초)가 적용된다. 오래 걸리는 DDL은 migrate CLI(0/0)로 실행한다.
