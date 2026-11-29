SHELL := /bin/bash
.SHELLFLAGS := -euo pipefail -c
.DEFAULT_GOAL := help

# image-test의 PROMPT는 환경 변수로만 전달한다 (레시피에서 셸 문자열로 보간하지 않는다).
# $(value ...)로 원문을 그대로 받아 make가 `$(shell ...)` 같은 참조를 전개하지 않게 한다.
override PROMPT := $(value PROMPT)
export PROMPT

# 기본 Ollama 모델 (config/models.yaml의 defaults와 일치해야 한다)
OLLAMA_DEFAULT_MODELS := qwen3:8b bge-m3

.PHONY: help setup check-prereqs up down kafka-ui dev build migrate db-drift topics seed tokenizers typecheck lint test test-unit e2e image-test

help: ## 사용 가능한 타깃 목록을 출력한다
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

check-prereqs: ## 필수 도구(node 24, pnpm 11, docker compose v2, uv, ollama)를 확인한다
	@node_version="$$(node -v 2>/dev/null || true)"; \
	if [[ ! "$$node_version" =~ ^v24\. ]]; then echo "error: Node.js 24.x is required (found: $${node_version:-none})" >&2; exit 1; fi
	@pnpm_version="$$(pnpm -v 2>/dev/null || true)"; \
	if [[ ! "$$pnpm_version" =~ ^11\. ]]; then echo "error: pnpm 11.x is required (found: $${pnpm_version:-none})" >&2; exit 1; fi
	@docker compose version >/dev/null 2>&1 || { echo "error: docker compose v2 is required" >&2; exit 1; }
	@command -v uv >/dev/null 2>&1 || { echo "error: uv is required (https://docs.astral.sh/uv/)" >&2; exit 1; }
	@command -v ollama >/dev/null 2>&1 || { echo "error: ollama is required (https://ollama.com)" >&2; exit 1; }
	@ollama list >/dev/null 2>&1 || { echo "error: ollama server is not running (start the Ollama app)" >&2; exit 1; }

setup: check-prereqs ## 의존성 설치, .env 생성, Ollama 모델 pull, image-gen venv, 빌드, 토크나이저 다운로드, git 훅 설치
	pnpm install --frozen-lockfile
	@if [ -f .env ]; then echo ".env already exists; leaving it unchanged"; else cp .env.example .env && echo "created .env from .env.example"; fi
	@installed="$$(ollama list | awk 'NR > 1 { print $$1 }')"; \
	for model in $(OLLAMA_DEFAULT_MODELS); do \
		if printf '%s\n' "$$installed" | grep -qxE "$${model}(:latest)?"; then \
			echo "ollama model $$model already installed"; \
		else \
			ollama pull "$$model"; \
		fi; \
	done
	@if [ "$${SKIP_IMAGE_GEN:-0}" = "1" ]; then \
		echo "SKIP_IMAGE_GEN=1: skipping tools/image-gen venv"; \
	else \
		uv sync --locked --project tools/image-gen; \
	fi
	pnpm build
	@if [ "$${SKIP_TOKENIZERS:-0}" = "1" ]; then \
		echo "SKIP_TOKENIZERS=1: skipping tokenizer download (token estimates fall back to a heuristic)"; \
	else \
		pnpm --filter @lcc/adapters run tokenizers; \
	fi
	pnpm exec lefthook install

up: ## 로컬 인프라(postgres, kafka)를 기동하고 healthy까지 기다린다 (kafka-ui는 make kafka-ui)
	docker compose up -d --wait

kafka-ui: ## 인증 없는 읽기 전용 kafka-ui(tools 프로필, 127.0.0.1:<KAFKA_UI_HOST_PORT, 기본 18080>)를 기동한다. 사용 후 반드시 make down으로 중지
	docker compose --profile tools up -d --wait kafka-ui

down: ## 로컬 인프라를 중지한다 (tools 프로필 포함, 볼륨은 유지)
	docker compose --profile tools down

build: ## TypeScript 프로젝트 참조 빌드 (tsc -b)
	pnpm build

dev: up build ## 인프라 기동 후 tsc watch + api + worker + web 실행
	pnpm run dev

migrate: build ## DB 마이그레이션 적용
	pnpm --filter @lcc/db run migrate

# 커밋된 마이그레이션의 임시 사본에 generate를 실행해 새 파일이 생기면 실패한다. 프로젝트 안에는 쓰지 않는다.
# generate는 이름 변경 등을 대화형으로 물을 수 있어 stdin을 /dev/null로 막는다 (멈추지 않고 실패하게).
# drizzle-kit은 --out 앞에 './'를 붙이므로 임시 디렉터리를 packages/db 기준 상대 경로로 넘긴다.
db-drift: build ## 스키마(dist)와 커밋된 마이그레이션의 차이(drift)를 검사한다 (drizzle-kit check 포함)
	@tmp="$$(mktemp -d "$${TMPDIR:-/tmp}/lcc-db-drift.XXXXXX")"; \
	trap 'rm -rf -- "$${tmp:?}"' EXIT; \
	cp -R packages/db/migrations "$$tmp/migrations"; \
	cd packages/db; \
	out="$$(node -e 'console.log(require("node:path").relative(process.cwd(), process.argv[1]))' "$$tmp/migrations")"; \
	./node_modules/.bin/drizzle-kit check --dialect=postgresql --out="$$out"; \
	./node_modules/.bin/drizzle-kit generate --dialect=postgresql --schema=./dist/schema/index.js --out="$$out" --name=drift </dev/null >"$$tmp/generate.log" 2>&1 || { cat "$$tmp/generate.log" >&2; exit 1; }; \
	if ! diff -r migrations "$$tmp/migrations" >"$$tmp/diff.log" 2>&1; then \
		echo "error: schema drift detected; run 'pnpm build && pnpm --filter @lcc/db run db:generate' and commit the migration" >&2; \
		cat "$$tmp/diff.log" >&2; \
		exit 1; \
	fi; \
	echo "db-drift: schema and migrations are in sync"

seed: build ## local 사용자 시드 (멱등)
	pnpm --filter @lcc/db run seed

topics: build ## config/topics.yaml 기준 Kafka 토픽 생성 (멱등)
	pnpm --filter @lcc/worker run topics

# 고정 리비전의 토크나이저 파일을 내려받아 sha256을 검증한다 (이미 받은 파일은 건너뛴다).
# 매니페스트의 모든 항목: pnpm --filter @lcc/adapters run tokenizers --all
tokenizers: build ## 기본 chat 모델 토크나이저 파일을 TOKENIZER_CACHE_DIR(기본 ./.cache/tokenizers)에 내려받는다
	pnpm --filter @lcc/adapters run tokenizers

typecheck: ## 전체 타입체크
	pnpm typecheck

lint: ## ESLint (--max-warnings 0)
	pnpm lint

test: typecheck lint ## typecheck -> lint -> vitest (unit + integration)
	pnpm test

test-unit: ## 단위 테스트만 실행 (통합 테스트 제외)
	pnpm test:unit

e2e: ## E2E 테스트 (M1 이후 추가 예정)
	@echo "E2E는 M1 이후 Playwright로 추가 예정"

image-test: build ## 이미지 생성 수동 테스트: make image-test PROMPT="..."
	pnpm --filter @lcc/worker run image-test
