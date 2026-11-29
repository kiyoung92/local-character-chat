# 요구사항

최종 수정: 2026-11-29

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
| M1 대화 (캐릭터·페르소나 CRUD, 세션, 스트리밍, 취소·재개, 모델 선택) | 계획 | [LLM·모델](design/LLM_AND_MODELS.md) |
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
- 요약되지 않은 턴은 잘라내지 않는다.
- TypeScript 타입 안정성 규칙은 완화 금지 ([정책](design/TYPE_SAFETY.md)).
- 신뢰할 수 없는 입력(Character Card, 이미지 업로드) 방어: 크기 제한, zip slip/압축 폭탄 검사 등.
- 하드 블록 안전 정책은 끌 수 없다.
- 코드 주석·커밋 메시지는 한국어.
