# 이벤트 아키텍처

최종 수정: 2026-11-29

> 합의된 설계이며 아직 구현되지 않았다 (M3 범위). 결정 배경은 [ADR-004](../DECISIONS.md).

## Transactional Outbox

- api 트랜잭션에서 도메인 쓰기와 `outbox` INSERT를 함께 수행한다.
- worker의 OutboxRelay가 `FOR UPDATE SKIP LOCKED`로 읽어 idempotent producer(`acks=all`)로 발행하고 `published_at`을 기록한다.
- 폴링 200ms + NOTIFY.
- 발행 완료 행은 7일 후 정리한다.
- pg-boss는 사용하지 않는다.
- 클라이언트: `@confluentinc/kafka-javascript`.

## 이벤트 봉투 (zod)

```
{ event_id (UUIDv7), type, schema_version, occurred_at, key, trace_id?, payload }
```

`payload`는 `type`별로 2차 검증한다. 스키마 원천은 `packages/shared`.

## 토픽

공통: 파티션 3, RF 1, 보존 7일, DLQ 30일.

| 토픽 | key | 이벤트 | 소비자 |
|---|---|---|---|
| `chat.message.v1` | `session_id` | created/edited/deleted | memory-chunker, memory-summarizer |
| `chat.session.v1` | - | branch_switched/deleted | memory-purger |
| `memory.summarize.urgent.v1` | - | - | memory-summarizer-urgent (게이트 없음) |
| `memory.summary.v1` | - | created | fact-extractor |
| `character.version.v1` | `character_id` | published/deleted | character-indexer |
| `image.generate.v1` | `character_id` | - | image-generator (exclusive lease) |
| `llm.call.v1` | - | completed/failed | trace-writer |

재시도/DLQ 토픽: `<topic>.retry.30s`, `<topic>.retry.5m`, `<topic>.dlq`.

## 소비자 규칙

- `processed_events(consumer, event_id)`를 결과 저장과 같은 트랜잭션에 기록한다 (멱등).
- DB 커밋 후 오프셋 커밋 (at-least-once).
- 재시도 헤더 `x-attempt`.
- 낡은 이벤트는 현재 상태를 재조회한 뒤 처리한다.
- 최종 실패는 `dead_letters`/`.dlq`로, `/api/ops/dlq`에서 조회·재처리.

## Kafka를 거치지 않는 것

토큰 스트리밍, 기억 검색, 설정 변경 알림(LISTEN/NOTIFY), foreground lease.

## 운영

- `config/topics.yaml` + `make topics` (멱등). zod로 검증.
- kafka-ui(`:18080`)로 consumer lag 확인.
- 메모리 부족 시 Redpanda로 대체 가능 (코드 변경 없음).
- 프로덕션 대응: Debezium CDC, Kafka 클러스터 + Schema Registry.
- 테스트: 중복 이벤트·장애 주입 (M3 완료 기준), `@testcontainers/kafka`.
