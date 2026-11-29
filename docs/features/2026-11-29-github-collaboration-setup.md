# GitHub 협업 설정

최종 수정: 2026-11-29

## 개요

상태: 완료

공개 GitHub 저장소 협업을 위한 이슈·PR 템플릿, 보안 정책, 브랜치 모델과 에이전트 작업 규칙을 추가한다. 결정 배경은 [ADR-021](../DECISIONS.md).

## 요구사항

- 범위
  - 한국어 이슈 템플릿(feature, bug, task)과 빈 이슈 비활성화 설정.
  - PR 템플릿: 기본(feature → develop)과 릴리스(develop → main).
  - 비공개 취약점 신고 전용 `SECURITY.md`.
  - `CLAUDE.md`에 브랜치 모델, 병합 방식, 초안·게시 규칙, 소유자 GitHub 설정 체크리스트 기록.
  - `.gitignore`에 비밀·초안 경로 추가.
- 비범위: M1 기능, CI 구성. (저장소 생성 후 push, 이슈·PR 생성, 저장소 설정은 소유자 요청으로 별도 수행)
- 소유자 결정: 초안 먼저 작성 후 요청 시에만 게시("B"), 개선된 템플릿 항목 전부 채택, 아래 브랜치 모델, `develop`을 기본 브랜치로 지정(닫기 키워드는 기본 브랜치를 대상으로 하는 PR에서만 동작하기 때문).
- 인수 기준
  - 템플릿 구조와 링크 규칙, 개인 정보 부재를 테스트가 검사한다.
  - `make test`, 코드 리뷰, 보안 리뷰 통과.

## 구현 계획

- 보안 리뷰: 필요 / DB 리뷰: 불필요 / QA: 불필요 (UI 변경 없음)

## 구현 내역

- `.github/ISSUE_TEMPLATE/feature.md`, `bug.md`, `task.md`, `config.yml`(빈 이슈 비활성화): 한국어 이슈 템플릿.
- `.github/pull_request_template.md`: feature/* → develop 기본 PR 템플릿. `Closes #N`, 검증 표, 공개 저장소 체크리스트 포함.
- `.github/PULL_REQUEST_TEMPLATE/release.md`: develop → main 릴리스 PR 템플릿.
- `SECURITY.md`: 비공개 취약점 신고만 받는다. 로컬 전용 보안 가정을 명시.
- `CLAUDE.md`(영어): 브랜치 모델 `main`(릴리스) / `develop`(통합, GitHub 기본 브랜치) / `feature/<short-title>`. feature → develop은 Squash and merge, develop → main은 Create a merge commit. 병합은 소유자가 수행. (대체됨 2026-11-29, [ADR-021](../DECISIONS.md), [M1 웹 UI 기반](2026-11-29-m1-web-ui-foundation.md): 사용자가 특정 PR의 병합을 명시적으로 요청한 경우에만 Claude가 병합한다. `CLAUDE.md`에 반영됨.) 이슈·PR 본문 초안은 루트 `/.drafts/`(gitignore)에 쓰고, git push·`gh` 쓰기는 사용자의 명시적 요청이 있을 때만 수행. 병합 후 로컬 동기화와 squash 병합 브랜치의 안전한 삭제(MERGED 상태와 `headRefOid` 확인). 소유자 GitHub 설정 체크리스트.
- `.gitignore`: `/.drafts/`, `.npmrc`, `.yarnrc.yml`, `id_rsa*`, `id_ed25519*`, `id_ecdsa*` 추가. `.npmrc`는 이력에 존재한 적이 없음을 확인했다.
- `packages/testing/test/infra-config.test.ts`: check-ignore 케이스, 템플릿 구조, 기본 브랜치 선언, 템플릿 내 상대 링크 금지, `.github/`·`SECURITY.md`·`CLAUDE.md`의 개인 정보 스캔 추가.

### 저장소 설정 (공개 저장소 생성 후 적용 완료)

- 기본 브랜치를 `develop`으로 지정.
- squash 병합 기본 메시지를 "Pull request title and description"로 설정.
- 브랜치별 허용 병합 방식을 rulesets로 제한.
- Private vulnerability reporting 활성화 (Settings → "Security and quality" → Advanced Security).
- 브랜치 보호 (`main`·`develop` 모두 PR 필수, 강제 push·삭제 금지; `develop`은 Squash만, `main`은 Merge만 허용).
- 병합 후 원격 head 브랜치 자동 삭제 (Automatically delete head branches).

위 항목은 소유자 요청에 따라 `gh`(repo edit, REST API rulesets, private-vulnerability-reporting)로 적용했고 API 조회로 확인했다.

### API·데이터 변경

없음.

## 검증 이력

### 1회차

| 항목 | 결과 |
|---|---|
| `make test` | 58 파일 / 1141 테스트 통과 (typecheck, lint 경고 0). CLAUDE.md 문구 조정 후 `infra-config.test.ts` 재실행 85/85 통과 |
| 코드 리뷰 1라운드 | `Changes required`: HIGH `Closes #`가 `develop`이 기본 브랜치가 아니면 무효 (소유자가 `develop` 기본 브랜치로 결정), MEDIUM 사용자 이름 기반 스캐너 오탐, MEDIUM 비공개 신고 활성화 필요, LOW 4건(PR 본문의 깨진 상대 링크, squash 제목의 설정 의존, remote 없는 pull, `.DS_Store` 취약성) |
| 코드 리뷰 2라운드 | `No blocking findings`, LOW 3건(보호된 develop에 ff-push, 브랜치별 병합 방식, PR 초안의 HTML 주석 제거) 모두 반영 |
| 보안 리뷰 1라운드 | `No security blockers`, LOW 3건(비공개 신고 활성화, 외부 공개 규칙 일반화, 초안 루트 경로와 게시 전 점검) 반영 |
| 보안 리뷰 2라운드 | `No security blockers`, 지적 없음 |
| DB 리뷰 / 브라우저 QA | 해당 없음 |

## 커밋

브랜치 `feature/github-templates`에서 커밋 후 이슈 #1, PR #2(feature → develop)로 게시. 해시는 문서에 적지 않는다.

## 후속 작업

- 소유자: PR #2 Squash and merge 후 로컬 동기화 요청.
- 다음 마일스톤: M1 대화.
