# Character Card V2/V3

최종 수정: 2026-11-29

> 합의된 설계이며 아직 구현되지 않았다 (M5 범위). 스키마 원천은 `packages/shared`의 zod.

## V2

```
{ spec: "chara_card_v2", spec_version: "2.0", data: {
  name, description, personality, scenario, first_mes, mes_example,
  alternate_greetings, system_prompt, post_history_instructions,
  creator_notes, character_book, tags, creator, character_version, extensions } }
```

PNG는 tEXt 청크 `chara` (base64 JSON).

## V3

- spec `chara_card_v3`, PNG 청크 `ccv3`.
- assets, CHARX (zip), nickname, creator_notes_multilingual, group_only_greetings, source, creation_date, modification_date, 로어북 데코레이터.

## 필드 매핑

| 카드 | 내부 |
|---|---|
| `first_mes` | `greeting` |
| `mes_example` | `example_dialogs` (`<START>` 분리) |
| `character_book` | `lorebook_entries` |
| `creator_notes` | `creator_notes` (UI 전용, 프롬프트 미사용) |
| 원본 전체 | `source_card` (손실 없는 재내보내기, `extensions` 보존) |

- 가져오기 시 언어 자동 감지 후 사용자가 확정 (`lang`).
- 원본 PNG는 `character_imports`에 그대로 보관.
- 내보내기: `GET /api/characters/:id/export`.

## 보안 (신뢰할 수 없는 입력)

- 파일 크기 제한, PNG 청크 크기 제한.
- CHARX zip slip / 압축 폭탄 검사.
- 외부 URL 에셋 자동 다운로드 금지.
- `creator_notes` sanitize.
- 안전 규칙은 카드 내용보다 우선.

## 개발 시 주의

공식 명세 저장소(`character-card-spec-v2`, `character-card-spec-v3`)로 필드를 검증한다.
