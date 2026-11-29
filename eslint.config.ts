import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// 타입 안정성 정책(docs/design/TYPE_SAFETY.md)에 따른 ESLint 설정. 규칙 완화는 사용자 승인 필요.

const TS_FILES = ['**/*.ts', '**/*.tsx'];

// typescript-eslint 8.74의 no-unsafe-* 규칙 전체를 error로 고정한다 (프리셋에 없는 것 포함)
const NO_UNSAFE_RULES = [
  'no-unsafe-argument',
  'no-unsafe-assignment',
  'no-unsafe-call',
  'no-unsafe-class-instance-assignment',
  'no-unsafe-declaration-merging',
  'no-unsafe-enum-assignment',
  'no-unsafe-enum-comparison',
  'no-unsafe-function-type',
  'no-unsafe-member-access',
  'no-unsafe-return',
  'no-unsafe-type-assertion',
  'no-unsafe-unary-minus',
] as const;
const noUnsafeRules = Object.fromEntries(NO_UNSAFE_RULES.map((name) => [`@typescript-eslint/${name}`, 'error'] as const));

// react-hooks 권장 규칙을 모두 error로 승격한다 (warn 없음)
const reactHooksRecommended = reactHooks.configs.flat.recommended;
const reactHooksRules = Object.fromEntries(
  Object.keys(reactHooksRecommended.rules).map((name) => [name, 'error'] as const),
);

// 패키지 간 의존 방향을 강제하기 위한 import 제한 헬퍼
const NODE_BUILTINS = {
  group: ['node:*'],
  message: 'This package must stay isomorphic (browser-safe); node:* imports are not allowed.',
};
const banPackages = (names: readonly string[], reason: string) =>
  names.map((name) => ({
    group: [name, `${name}/*`],
    message: reason,
  }));

// core는 AbortSignal 등 웹 표준 타입을 위해 lib DOM을 쓰지만, 브라우저/Node 전용 전역은 금지한다
const ISOMORPHIC_RESTRICTED_GLOBALS = [
  'window',
  'document',
  'navigator',
  'location',
  'history',
  'localStorage',
  'sessionStorage',
  'alert',
  'self',
  'process',
  'Buffer',
  '__dirname',
  '__filename',
  'require',
].map((name) => ({ name, message: `${name} is environment-specific; this package must stay isomorphic.` }));

export default defineConfig(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      'packages/db/migrations/**',
      'tools/image-gen/.venv/**',
      'data/**',
      '**/coverage/**',
    ],
  },

  // 기본: JS 권장 + typescript-eslint strict/stylistic (타입 정보 사용)
  {
    files: TS_FILES,
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
      reportUnusedInlineConfigs: 'error',
    },
    rules: {
      ...noUnsafeRules,
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-assertions': [
        'error',
        { assertionStyle: 'as', objectLiteralTypeAssertions: 'never' },
      ],
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': true,
          'ts-nocheck': true,
          minimumDescriptionLength: 10,
        },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: false, requireDefaultForNonUnion: true },
      ],
      '@typescript-eslint/strict-boolean-expressions': [
        'error',
        {
          allowString: false,
          allowNumber: false,
          allowNullableObject: false,
          allowNullableBoolean: false,
          allowNullableString: false,
          allowNullableNumber: false,
          allowNullableEnum: false,
          allowAny: false,
        },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/prefer-promise-reject-errors': 'error',
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        {
          allowAny: false,
          allowBoolean: false,
          allowNever: false,
          allowNullish: false,
          allowNumber: false,
          allowRegExp: false,
        },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports' },
      ],
      '@typescript-eslint/consistent-type-exports': 'error',
      '@typescript-eslint/no-import-type-side-effects': 'error',
      eqeqeq: ['error', 'always'],
    },
  },

  // 루트 설정 파일 (eslint.config.ts, vitest.config.ts 등)과 Node 패키지
  {
    files: ['*.ts', 'packages/{db,adapters,testing}/**/*.ts', 'apps/{api,worker}/**/*.ts'],
    languageOptions: { globals: { ...globals.node } },
  },

  // NestJS 앱: 데코레이터 메타데이터를 파서에 알려 DI 클래스 import가 `import type`으로 바뀌지 않게 한다
  {
    files: ['apps/api/**/*.ts', 'apps/worker/**/*.ts'],
    languageOptions: {
      parserOptions: {
        emitDecoratorMetadata: true,
        experimentalDecorators: true,
      },
    },
    rules: {
      // Nest @Module 클래스는 데코레이터가 붙은 빈 클래스다 (규칙 옵션이며 비활성화가 아니다)
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
    },
  },

  // 운영 코드에서 테스트 헬퍼(@lcc/testing) import 금지. 테스트 파일(test/**)에서만 허용한다
  {
    files: ['packages/{db,adapters}/src/**/*.ts', 'apps/{api,worker}/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: banPackages(['@lcc/testing'], 'Test helpers must not be imported from production code.'),
        },
      ],
    },
  },

  // @lcc/db: shared에만 의존한다
  {
    files: ['packages/db/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...banPackages(['@lcc/core', '@lcc/adapters'], '@lcc/db may depend only on @lcc/shared.'),
            ...banPackages(['@lcc/testing'], 'Test helpers must not be imported from production code.'),
          ],
        },
      ],
    },
  },

  // @lcc/adapters: core, shared에만 의존한다
  {
    files: ['packages/adapters/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...banPackages(['@lcc/db'], '@lcc/adapters may depend only on @lcc/core and @lcc/shared.'),
            ...banPackages(['@lcc/testing'], 'Test helpers must not be imported from production code.'),
          ],
        },
      ],
    },
  },

  // @lcc/testing: core, shared에만 의존한다
  {
    files: ['packages/testing/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: banPackages(['@lcc/db', '@lcc/adapters'], '@lcc/testing may depend only on @lcc/core and @lcc/shared.'),
        },
      ],
    },
  },

  // @lcc/core: shared에만 의존하며 브라우저에서도 쓸 수 있어야 한다
  {
    files: ['packages/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            NODE_BUILTINS,
            ...banPackages(['@lcc/db', '@lcc/adapters', '@lcc/testing'], '@lcc/core may depend only on @lcc/shared.'),
          ],
        },
      ],
      'no-restricted-globals': ['error', ...ISOMORPHIC_RESTRICTED_GLOBALS],
    },
  },

  // @lcc/shared: 순수 zod 패키지이며 다른 워크스페이스 패키지에 의존하지 않는다
  {
    files: ['packages/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            NODE_BUILTINS,
            ...banPackages(
              ['@lcc/core', '@lcc/db', '@lcc/adapters', '@lcc/testing'],
              '@lcc/shared must not depend on other workspace packages.',
            ),
          ],
        },
      ],
      'no-restricted-globals': ['error', ...ISOMORPHIC_RESTRICTED_GLOBALS],
    },
  },

  // 웹: React hooks 규칙, 브라우저 전역, 서버 전용 패키지 import 금지 (shared만 허용)
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    // vite/vitest 설정 파일은 Node에서 실행되므로 아래 별도 블록에서 다룬다
    ignores: ['apps/web/*.config.ts'],
    plugins: reactHooksRecommended.plugins,
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      ...reactHooksRules,
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['node:*'], message: 'The web app runs in the browser; node:* imports are not allowed.' },
            ...banPackages(
              ['@lcc/db', '@lcc/adapters', '@lcc/core', '@lcc/testing'],
              'The web app may depend only on @lcc/shared.',
            ),
          ],
        },
      ],
    },
  },

  // 웹 빌드/테스트 설정 파일: Node 전역 허용, 서버 전용 패키지 import 금지는 유지
  {
    files: ['apps/web/*.config.ts'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: banPackages(
            ['@lcc/db', '@lcc/adapters', '@lcc/core', '@lcc/testing'],
            'The web app may depend only on @lcc/shared.',
          ),
        },
      ],
    },
  },
);
