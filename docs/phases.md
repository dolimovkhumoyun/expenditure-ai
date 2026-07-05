# Implementation Phases

Work strictly phase by phase. A phase is done only when its acceptance criteria and tests pass. The schema is multi-tenant from day one (chatId everywhere), but product features (quotas, admin, billing) come in later phases — early phases run with a single test chat.

## Phase 0 — Monorepo Skeleton (1 day)
- pnpm workspace: `apps/server`, `apps/worker`, `packages/db`, `packages/shared`.
- TypeScript strict, ESLint (+ rule forbidding raw prisma outside packages/db), Prettier, vitest.
- Docker Compose: postgres + redis. Prisma init with the **full multi-tenant schema** (database.md), migration, seed script (categories template, one admin user).
- Fastify server with health endpoint; grammY in polling mode (dev); BullMQ round-trip (enqueue → worker logs it). pino + config module (zod).
- **Done when:** `docker compose up` + `pnpm dev` gives a bot that echoes in a test group through the queue.

## Phase 1 — Onboarding & Tenancy Core (1–2 days)
- `my_chat_member` handling: Chat upsert, owner registration, category seeding, welcome + language/currency/timezone setup buttons, `/settings`.
- Tenancy middleware in webhook path (load chat, status gate). Tenancy Prisma extension + scoped repositories with tests.
- **Done when:** adding the bot to a fresh group fully onboards it; isolation extension tests pass.

## Phase 2 — Text Pipeline (1–2 days)
- Pre-filters, classifier, extractor (DeepSeek), zod schemas, retry logic, currency utils.
- Transaction create (idempotent on `(chatId, rawMessageId)`), confirmation reply, `LlmUsage`→`Usage` accounting.
- Fixture corpus + mocked-provider tests + `pnpm eval`.
- **Done when:** ≥ 90% of text fixtures pass end-to-end into Postgres in two parallel test chats without cross-contamination.

## Phase 3 — Corrections, Commands, PENDING (1 day)
- Fix/Delete callbacks (payer/admin permission, chat verification), `/undo`, `/month`, `/week`.
- Low-confidence PENDING flow with confirm/edit/discard buttons.
- **Done when:** a wrong entry is fully correctable from Telegram; forged-callback tests pass.

## Phase 4 — Voice (½–1 day)
- OGG download → Whisper → pipeline; 2-min cap; voiceMinutes accounting; error handling (silence, music).
- **Done when:** voice fixtures in uz/ru/en log correctly.

## Phase 5 — Receipts (1–2 days)
- Photo handler → Gemini vision → same validation path; receipts counter.
- **Done when:** ≥ 8/10 real receipt photos extract total + date + merchant.

## Phase 6 — Quotas, Rate Limits, Q&A (1–2 days)
- Plan definitions (`packages/shared/plans.ts`), quota gate before enqueue, daily limit notice, QuotaOverride support.
- Redis token-bucket rate limiting (chat + user), global daily budget circuit breaker.
- Q&A: report tools, tool-calling loop, @mention//`/ask` trigger, qaRequests quota.
- **Done when:** quota/rate-limit/isolation test suites pass; "сколько мы потратили на еду в июне?" answers correctly and only from the asking chat's data.

## Phase 7 — Admin Panel (3–4 days)
- Admin API: auth (argon2 + TOTP, JWT + refresh rotation), RBAC, audit middleware.
- Endpoints: dashboard KPIs, chats (list/detail/suspend/activate/quota-override/service-message/export), users (ban), transactions browser, usage & DLQ viewer, audit log. Support tickets (`/support` → panel reply).
- React SPA: Login, Dashboard, Chats, ChatDetail, Users, Transactions, Usage, AuditLog pages.
- **Done when:** Playwright smoke passes (login → suspend → bot ignores chat → activate → override → audit trail visible); authz matrix tests pass.

## Phase 8 — Billing (1–2 days)
- `/plan` command, Stars invoice flow (`XTR`), pre-checkout validation, Subscription creation, idempotency on charge id.
- Daily expiry job; admin refund + comp actions; Billing page + revenue chart.
- **Done when:** end-to-end test purchase in Telegram test environment upgrades and later expires a chat correctly.

## Phase 9 — Production Hardening (1–2 days)
- Webhook mode + secret token, nginx (bot server + admin subdomain), Dockerfiles, compose prod profile.
- Sentry, Prometheus metrics, pg_dump cron (encrypted, 30-day retention) + tested restore, data-retention purge jobs, broadcast feature.
- Runbook in README: deploy, rollback, restore, rotating keys, handling a runaway-cost chat.
- **Done when:** bot serves a real group via webhook on the VPS, survives restart with no lost/duplicated messages, restore drill documented.

## Backlog (post-launch)
- Monthly auto-summary posted to chats; budgets & alerts; CSV/Excel export for chat owners via bot; multi-expense messages; category learning from corrections; web dashboard for end users; additional languages; full support ticketing.
