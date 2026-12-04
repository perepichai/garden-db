// @ts-check
const eslint = require('@eslint/js');
const { defineConfig } = require('eslint/config');
const tseslint = require('typescript-eslint');
const angular = require('angular-eslint');

// Inside web/ import without the .ts extension, also through the alias. `allowImportingTsExtensions` in tsconfig.json
// exists only for the shared catalog (@ui-catalog/*), whose files import each other with .ts for Node and Deno.
const importRules = [
  {
    regex: '^\\.{1,2}/.*\\.ts$',
    message: 'Import without the .ts extension inside web/ (.ts is only for the shared catalog).',
  },
  {
    regex: '^@ui-catalog/.*\\.ts$',
    message:
      'Import the shared catalog without the .ts extension: @ui-catalog/schemas, not @ui-catalog/schemas.ts.',
  },
];
// Placeholder fixtures never reach the production bundle: they are imported only by unit tests and by dev-only files
// (*.dev.ts, swapped in through fileReplacements of the development build). Type-only imports are erased and allowed.
// The production build is also checked by scripts/check-bundle.mjs (web-ci), which catches a dynamic import() too.
const fixturesRule = {
  regex: '^@ui-catalog/fixtures$',
  allowTypeImports: true,
  message:
    'Fixtures are dev/test-only: import them in *.spec.ts or *.dev.ts (development fileReplacements) only.',
};

module.exports = defineConfig([
  {
    files: ['**/*.ts'],
    extends: [
      eslint.configs.recommended,
      tseslint.configs.recommended,
      tseslint.configs.stylistic,
      angular.configs.tsRecommended,
    ],
    processor: angular.processInlineTemplates,
    rules: {
      // Project style: arrow functions only, expression bodies where the body is a single return.
      'func-style': ['error', 'expression'],
      'prefer-arrow-callback': 'error',
      'arrow-body-style': ['error', 'as-needed'],
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { patterns: [...importRules, fixturesRule] },
      ],
      '@angular-eslint/directive-selector': [
        'error',
        {
          type: 'attribute',
          prefix: 'gdb',
          style: 'camelCase',
        },
      ],
      '@angular-eslint/component-selector': [
        'error',
        {
          type: 'element',
          prefix: 'gdb',
          style: 'kebab-case',
        },
      ],
    },
  },
  {
    files: ['**/*.spec.ts', '**/*.dev.ts'],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', { patterns: importRules }],
    },
  },
  {
    files: ['**/*.html'],
    extends: [angular.configs.templateRecommended, angular.configs.templateAccessibility],
    rules: {},
  },
]);
