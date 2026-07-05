import { defineConfig } from '@playwright/test';

// The Playwright runner process imports @budget/db / @budget/shared (globalSetup + spec), which load the
// zod-validated config at import time — so the runner needs the same env the servers get. Set safe
// defaults here (before those imports) so `pnpm test:e2e` is self-contained with just Postgres + Redis up.
process.env.BOT_TOKEN ??= 'e2e-dummy-token';
process.env.DATABASE_URL ??= 'postgresql://budget:budget@localhost:5432/budget?schema=public';
process.env.REDIS_URL ??= 'redis://localhost:6379';
process.env.ADMIN_JWT_SECRET ??= 'e2e-jwt-secret';
process.env.ADMIN_REFRESH_SECRET ??= 'e2e-refresh-secret';

/**
 * Admin panel smoke (docs/testing.md §4). Boots the admin API (apps/server) and the SPA (apps/admin-web,
 * which dev-proxies /admin/api → :3000), seeds a known operator + chat via globalSetup, then drives the
 * browser: login (TOTP) → suspend → activate → quota override → audit trail.
 *
 * Requires Postgres + Redis up (`docker compose up -d`) and browsers installed (`pnpm exec playwright
 * install chromium`). A dummy BOT_TOKEN is fine — only the admin HTTP API is exercised.
 */
const SERVER_ENV = {
  ...process.env,
  NODE_ENV: 'development',
  BOT_TOKEN: process.env.BOT_TOKEN ?? 'e2e-dummy-token',
  DATABASE_URL:
    process.env.DATABASE_URL ?? 'postgresql://budget:budget@localhost:5432/budget?schema=public',
  REDIS_URL: process.env.REDIS_URL ?? 'redis://localhost:6379',
  ADMIN_JWT_SECRET: process.env.ADMIN_JWT_SECRET ?? 'e2e-jwt-secret',
  ADMIN_REFRESH_SECRET: process.env.ADMIN_REFRESH_SECRET ?? 'e2e-refresh-secret',
};

export default defineConfig({
  testDir: './tests/e2e',
  globalSetup: './tests/e2e/global-setup.ts',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
  },
  webServer: [
    {
      command: 'pnpm --filter @budget/server start',
      url: 'http://localhost:3000/health',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: SERVER_ENV,
    },
    {
      command: 'pnpm --filter @budget/admin-web dev',
      url: 'http://localhost:5173',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
});
