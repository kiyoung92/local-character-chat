# 타입 안정성 정책

최종 수정: 2026-11-29

> **사용자 필수 요구. 완화 금지.** 규칙을 끄거나 느슨하게 하려면 사용자 승인이 필요하다.
>
> M0에서 아래 정책이 실제로 구성되었다 (`tsconfig.base.json`, `eslint.config.ts`). 저장소에는 `@ts-ignore`, `@ts-nocheck`, `eslint-disable`, 명시적 `any`가 없다. 정책 대비 실제 설정은 `## M0 실제 구성`에 정리한다.

## tsconfig.base

`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`, `allowUnreachableCode: false`, `allowUnusedLabels: false`, `isolatedModules`, `verbatimModuleSyntax`, `forceConsistentCasingInFileNames`, `skipLibCheck: true`.

프로젝트 참조 (`composite`, `tsc -b`).

## 앱별 설정

| 대상 | 설정 |
|---|---|
| api/worker | `module: NodeNext`, `experimentalDecorators`, `emitDecoratorMetadata` |
| web | `module: ESNext`, `moduleResolution: Bundler` |

## DTO

class-validator 대신 zod + `ZodValidationPipe`.

## ESLint

typescript-eslint `strictTypeChecked` + `stylisticTypeChecked`. `--max-warnings 0`.

error로 설정할 규칙:
- `no-explicit-any`, `no-unsafe-*`
- `consistent-type-assertions` (객체 리터럴 단언 금지)
- `no-non-null-assertion`
- `ban-ts-comment` (`@ts-expect-error`는 설명 필수)
- `switch-exhaustiveness-check`
- `strict-boolean-expressions`
- `no-floating-promises`, `no-misused-promises`
- `only-throw-error`, `prefer-promise-reject-errors`
- `restrict-template-expressions`
- `consistent-type-imports`

## 런타임 경계 zod 검증

env, `models.yaml`/`topics.yaml`, HTTP 요청/응답, SSE, Kafka 이벤트, Ollama 응답, Character Card, DB jsonb, 사이드카/CLI 결과.

## 타입 설계 규칙

- 브랜드 타입 ID (`SessionId`, `MessageId`, `CharacterVersionId` 등).
- 판별 유니온 + `assertNever`.
- 예상된 실패는 `Result` 타입.
- Drizzle 타입 추론 활용.
- 공유 zod 스키마가 단일 원천.

## 강제 수단

- `make test` 첫 단계가 typecheck + lint.
- lefthook pre-commit.
- Vitest `expectTypeOf` 타입 테스트.
- 리뷰 체크리스트: 새 `as` 단언, 억제 주석, 규칙 비활성화 여부.

## M0 실제 구성

### TypeScript

- `tsconfig.base.json`에 위 옵션 전체를 설정한다. 추가로 `target`/`lib` `ES2024`, `module`/`moduleResolution` `NodeNext`, `esModuleInterop`, `declaration`, `declarationMap`, `sourceMap`, `types: []`(패키지별로 필요한 타입만 opt-in)를 둔다. **어떤 패키지도 엄격성 옵션을 덮어쓰지 않는다**. `erasableSyntaxOnly`는 Nest 생성자 파라미터 프로퍼티 때문에 켜지 않는다.
- 패키지별 `tsconfig.build.json`(composite, `src`만, `dist` 출력)과 `tsconfig.json`(noEmit, `src`+`test`+설정 파일, 의존 패키지 build 참조). 루트 `tsconfig.build.json`은 솔루션 파일(web 제외), 루트 `tsconfig.json`은 `eslint.config.ts`·`vitest.config.ts`용.
- api/worker는 `experimentalDecorators` + `emitDecoratorMetadata`. web은 `module: ESNext`, `moduleResolution: Bundler`, `lib: [ES2024, DOM, DOM.Iterable]`, `jsx: react-jsx`, `types: ["vite/client"]`, `noEmit`만 덮어쓴다.
- 버전: TypeScript 6.0.3, typescript-eslint 8.74.0 (TS 7 네이티브 프리뷰는 타입 린트 API가 없어 사용하지 않는다).

### ESLint (`eslint.config.ts`, flat config)

- `@eslint/js` recommended + `tseslint.configs.strictTypeChecked` + `stylisticTypeChecked`, `parserOptions.projectService: true`. 실행은 `eslint . --max-warnings 0`.
- `no-unsafe-*` 12개 규칙 전체(`no-unsafe-class-instance-assignment`, `no-unsafe-type-assertion` 등 프리셋에 없는 것 포함)를 명시적으로 `error`로 고정한다.
- 그 외 error: `no-explicit-any`, `consistent-type-assertions`(`assertionStyle: 'as'`, `objectLiteralTypeAssertions: 'never'`), `no-non-null-assertion`, `ban-ts-comment`(`ts-expect-error`는 설명 10자 이상 필요, `ts-ignore`/`ts-nocheck` 금지), `switch-exhaustiveness-check`, `strict-boolean-expressions`(문자열·숫자·nullable 객체 불허), `no-floating-promises`, `no-misused-promises`, `only-throw-error`, `prefer-promise-reject-errors`, `restrict-template-expressions`, `consistent-type-imports`/`consistent-type-exports`/`no-import-type-side-effects`, `eqeqeq`.
- `apps/api/**`, `apps/worker/**`: `emitDecoratorMetadata`/`experimentalDecorators` 파서 옵션(DI 클래스 import가 `import type`으로 바뀌지 않게 함), `@typescript-eslint/no-extraneous-class`는 `allowWithDecorator: true` (Nest `@Module` 클래스용 규칙 옵션이며 비활성화가 아님). 인터페이스 의존성은 `@Inject(TOKEN)`.
- `apps/web/**`: `eslint-plugin-react-hooks` 권장 규칙을 모두 `error`로 승격, 브라우저 globals, `@lcc/db`/`@lcc/adapters`/`@lcc/core`/`@lcc/testing`/`node:*` import 금지. `packages/shared`·`packages/core`: `node:*`, `@lcc/db`, `@lcc/adapters` 금지(shared는 `@lcc/core`도 금지).
- ignore: `**/dist/**`, `**/node_modules/**`, `packages/db/migrations/**`, `tools/image-gen/.venv/**`, `data/**`, `coverage/**`.

### `no-unsafe-class-instance-assignment` 대응: `Readonly<Pick<NestApplicationOptions, ...>>`

`NestApplicationOptions`는 클래스 타입이라 객체 리터럴을 `as`로 단언하거나 직접 넘기면 `no-unsafe-class-instance-assignment`(및 `consistent-type-assertions`의 리터럴 단언 금지)에 걸린다. 규칙을 끄지 않고, **필요한 필드만 고른 타입으로 상수를 선언**한다.

```ts
// apps/api/src/app.factory.ts
const APP_OPTIONS: Readonly<Pick<NestApplicationOptions, 'bufferLogs'>> = { bufferLogs: true };
```

같은 패턴을 `apps/worker/src/main.ts`(`CONTEXT_OPTIONS`), api 테스트(`logger: false`)에 쓴다. 새로 Nest 옵션을 넘길 때도 이 패턴을 따른다.

### 런타임 경계 zod 검증 (M0 구현분)

env(변수 이름만 보고하고 값은 노출하지 않음), `models.yaml`/`topics.yaml`(경로 포함 에러 메시지, `z.prettifyError`), Ollama `/api/version`·`/api/tags` 응답, API 응답(`@ZodResponse`), web의 `/api/health` 응답, localStorage `lcc.theme`. M1 이후: HTTP 요청 본문, SSE, Kafka 이벤트, Character Card, DB jsonb 읽기.

### 강제 수단 (실제)

- `make test`: typecheck → lint → vitest. `pnpm typecheck` = `tsc -b tsconfig.build.json && pnpm -r run typecheck && tsc -p tsconfig.json --noEmit`.
- lefthook pre-commit(순차): `pnpm typecheck`, `pnpm exec eslint --max-warnings 0 --no-warn-ignored {staged_files}` (프로젝트 참조 구조에서는 파일 단위 타입체크가 의미 없어 전체 증분 타입체크).
- 타입 테스트: shared의 `ids.test-d.ts`(브랜드 비할당성), `envelope.test-d.ts`, `health.test-d.ts`, core의 `ports.test-d.ts`.
