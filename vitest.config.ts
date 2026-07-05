import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['packages/**/src/**/*.test.ts', 'apps/**/src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', 'apps/admin-web/**'],
    // Dummy values so the eager `config` singleton (packages/shared) loads under test.
    env: {
      BOT_TOKEN: 'test-token',
      DATABASE_URL: 'postgresql://budget:budget@localhost:5432/budget?schema=public',
      REDIS_URL: 'redis://localhost:6379',
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
    },
  },
});
