# 기억 시스템·리랭커

최종 수정: 2026-11-29

> 합의된 설계이며 아직 구현되지 않았다 (M4, M6 범위). 기억은 세션 단위로 분리된다.

## 기억 계층

| 계층 | 설명 | 주입 방식 |
|---|---|---|
| 단기 | 최근 K턴 | 항상 |
| 요약 | 24턴 청크, 상위 요약 (계층형) | 항상 (③) |
| 핵심 사실 | 중요도 ≥8 | 항상 주입 (②) |
| 일반 사실 | 중요도 <8 | 검색 |
| 에피소드 청크 | 2~4턴 + 임베딩 | 검색 |
| 고정 노트 | 사용자 입력 | 항상 주입 (②) |

## 검색 파이프라인

1. 최신 유저 메시지(+직전 AI 응답 일부) 임베딩 1회.
2. 하이브리드 SQL 1회 (활성 분기 경로 필터): pgvector 코사인 top 40 ∪ pg_trgm top 40.
3. RRF → ×최신성 감쇠 ×중요도 → 후보 20.
4. Reranker (토글).
5. 최종 6 + 로어북.

- 로어북 트리거: 최근 3턴 키워드 매칭 OR `use_semantic`이면 임베딩 유사도 임계치.
- 요약·사실 추출은 Ollama `format`에 JSON Schema 지정.
- 사실 충돌 시 기존 사실에 `superseded_by` 설정 (이력 보존, 주입 제외).
- 청크 ID = hash(session_id, start_msg, end_msg, embed_model_version). 분기 대응 `branch_leaf_id`, 무효화는 `invalidated_at`.
- 임베딩은 `bge-m3` (dense 1024). 모델 교체는 `embed_model` + blue/green 재색인.
- 파생 작업(요약/사실 추출/청크)은 Kafka 이벤트로 처리 ([이벤트](EVENT_ARCHITECTURE.md)); GPU 스케줄러에 따라 P2/P3는 채팅 중 일시 정지.
- 성능 목표: 기억 검색 < 100ms (리랭커 off). 완료 기준은 eval 기억 회상 기준선 (M4).

## 리랭커 토글

구현체:
- `NoopReranker` (기본)
- `OnnxReranker`: onnxruntime-node, int8, 지연 로드, piscina 워커 스레드, 10분 유휴 시 언로드
- `HttpReranker`: Python 사이드카 (sentence-transformers + MPS), 모델 `bge-reranker-v2-m3`

설정 적용 순서: 세션 `rerank_mode` (`inherit`/`on`/`off`) → 전역 `app_settings.reranker` → `.env`의 `RERANKER=noop`.

설정 값: `{ enabled, provider, candidates: 20, topK: 6, timeoutMs: 600 }`. LISTEN/NOTIFY로 재시작 없이 반영.

폴백:
- 타임아웃 시 1단계(RRF) 순서 사용.
- 연속 3회 실패 시 서킷 열림 30초 (noop), health 통과 시 복귀.

UI/관측:
- UI 상태 배지, 디버그 패널에서 리랭크 전후 순위 비교.
- `llm_calls`에 `rerank_applied`, `rerank_provider`, `rerank_ms`, `fallback_reason` 기록.
- eval에서 on/off 비교 (`make eval ... RERANK=off`).

플랫폼 권장: Mac에서는 Node ONNX가 GPU 가속을 못 받아 느리므로 `http`, Ubuntu+NVIDIA는 `onnx`(CUDA).

M6 완료 기준: 리랭커 장애 시에도 채팅 정상.
