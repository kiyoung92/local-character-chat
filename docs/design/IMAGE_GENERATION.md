# 이미지 생성·Blob 저장

최종 수정: 2026-11-29

> 설계는 합의되었고 벤치마크는 실측값이다. 코드는 아직 없다 (M5.5 범위). 결정 배경은 [ADR-007](../DECISIONS.md), [ADR-008](../DECISIONS.md).

## 이미지 생성 (아바타)

- 모델: FLUX.2 Klein 4B, mflux 0.24.0, `mflux-generate-flux2 --model flux2-klein-4b --quantize 4`.
- **방식: CLI 서브프로세스 (Python 서버 없음)**. worker의 `MfluxCliImageGenerator`가 `tools/image-gen/.venv/bin/mflux-generate-flux2`를 인자 배열로 spawn (셸 미사용).
  - `--seed a b`로 한 번 로딩에 여러 장 생성.
  - 타임아웃 5분. AbortSignal → SIGTERM, 5초 후 SIGKILL.
  - 종료 후 메모리 자동 반환.
- Python 환경: `tools/image-gen/pyproject.toml` (`mflux==0.24.0`, requires-python `>=3.12,<3.13`) + `uv.lock`. `make setup`이 `uv sync`. 직접 CLI 코드는 작성하지 않는다 (필요 시 얇은 래퍼 추가).
- `config/models.yaml` 이미지 프로필: `executable`, `args`(model, quantize 4, steps 4, 768×768), `timeout_ms` 300000.
- 흐름: 요청 → Kafka `image.generate.v1` → exclusive lease (Ollama 모델 언로드) → 생성 → BlobStorage 저장 → lease 해제.
- 프롬프트: `qwen3:8b`가 캐릭터 설명(한국어)을 영어 이미지 프롬프트로 변환 + 스타일 프리셋(애니메/반실사/수채화) + 아바타 구도 템플릿. 기본 후보 2장, 768×768. 이미지 프롬프트에도 안전 하드 블록 적용.
- 대안 어댑터: `ComfyUiImageGenerator` (SDXL 애니메 모델), `HttpImageGenerator` (프로덕션), `OllamaImageGenerator` (Ollama 기능 복원 시).
- 후속 검토: `mflux-save`로 4bit 모델을 미리 저장해 로딩 최대 메모리·디스크 절감 실측.
- 수동 테스트: `make image-test PROMPT="..."` (계획).

### 실측 벤치마크 (2026-11-29, M1 Pro)

| 항목 | 값 |
|---|---|
| 768×768 4단계 생성 시간 | 33~37초 |
| 로딩 (캐시 있을 때) | 약 6초 |
| 생성 중 MLX 최대 메모리 | 3.41GB |
| 프로세스 최대 메모리 | 약 8GB (bf16 로드 후 런타임 양자화) |
| HF 캐시 | 약 17GB (`~/.cache/huggingface`) |
| 품질 | 애니메풍 아바타 양호, seed가 달라도 특징 유지 |

## 이미지 저장 (BlobStorage)

- 위치 `data/` (gitignore, 환경 변수 `BLOB_ROOT`):
  - `data/blobs/sha256/ab/cd/<sha256>.<ext>`
  - `data/tmp/`
  - `data/backups/`
- 저장 절차:
  1. 크기 제한 (20MB) + 매직 바이트 확인
  2. sharp 디코딩/재인코딩 (`limitInputPixels`, EXIF 제거; 원본 PNG/WebP 무손실, 512/256 WebP 변형)
  3. sha256 계산
  4. `data/tmp` 쓰기 · fsync · rename
  5. [tx] DB 기록 (`blobs`, `blob_variants` 등)
- 원본 카드 PNG는 재인코딩하지 않고 그대로 보관 (`character_imports`).
- 제공: `GET /api/blobs/:sha256` — 64 hex 검증, 서버가 경로 조합, `Cache-Control` immutable, `ETag=sha256`, `nosniff`.
- GC: 미참조 24시간 경과 blob 삭제 (일 1회 + 수동). 미선택 후보는 7일 보관.
- 백업: `make backup` (pg_dump + `data/blobs` 동시), `make restore`.
- 포트 `BlobStorage`, 구현 `LocalFsBlobStorage`. 프로덕션 대응: S3/MinIO + CDN.
- 완료 기준(M5.5): 생성·저장·제공 통합 테스트.
