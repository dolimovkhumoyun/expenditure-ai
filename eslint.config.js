// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * Hard Rule #1 (CLAUDE.md / database.md §3): raw Prisma access is forbidden outside
 * `packages/db`. The generated client (`@prisma/client`, `.prisma/client`) may only be
 * imported inside `packages/db`; everywhere else code must go through the scoped
 * repositories exported from `@budget/db`.
 */
const noRawPrisma = {
  'no-restricted-imports': [
    'error',
    {
      paths: [
        {
          name: '@prisma/client',
          message:
            'Raw Prisma is forbidden outside packages/db. Use the scoped repositories from @budget/db.',
        },
      ],
      patterns: [
        {
          group: ['.prisma/client', '.prisma/client/*', '@prisma/client/*'],
          message:
            'Raw Prisma is forbidden outside packages/db. Use the scoped repositories from @budget/db.',
        },
      ],
    },
  ],
};

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/build/**',
      '**/node_modules/**',
      '**/.prisma/**',
      'packages/db/src/generated/**',
      'apps/admin-web/dist/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      ...noRawPrisma,
    },
  },
  {
    // packages/db is the only place allowed to touch Prisma directly.
    files: ['packages/db/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': 'off',
    },
  },
  {
    // Config files and standalone scripts run in Node and may use console.
    files: ['**/*.config.{ts,js,mjs}', 'scripts/**/*.{js,mjs}'],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly' },
    },
    rules: {
      'no-console': 'off',
    },
  },
);
