# CLAUDE.md — Family Budget Bot (Multi-Tenant Product)

Telegram bot that any group can add to log expenses from text / voice / receipt photos in Uzbek, Russian, and English into PostgreSQL (tenant = chat), answer spending questions, with quotas, Telegram Stars billing, and an operator admin panel.

Full specs in `docs/`: `architecture.md`, `database.md`, `llm-pipeline.md`, `tenancy.md`, `admin-panel.md`, `security.md`, `testing.md`, `phases.md`, `environment.md`. **Read the relevant doc before implementing a feature.**

## Stack (do not deviate without asking)

- pnpm monorepo: `apps/server` (Fastify: webhook + admin API), `apps/worker` (BullMQ), `apps/admin-web` (React+Vite SPA), `packages/db` (Prisma), `packages/shared` (zod schemas, types, plans).
- Node.js 22, TypeScript strict, PostgreSQL 16, Redis, grammY, zod, pino, vitest, Playwright.
- LLMs behind interfaces in `apps/worker/src/llm/provider.ts`: DeepSeek-V3 (text), Gemini 2.5 Flash (receipts), Whisper (voice).

## Hard Rules

1. **Tenant isolation above all.** Every tenant-model query goes through the chatId-required Prisma extension / scoped repositories from `packages/db`. Raw prisma on tenant models outside `packages/db` is forbidden (ESLint rule enforces). Cross-tenant access only via `adminPrisma` in admin routes.
2. **No LLM output reaches the database without zod validation.** Parse → validate → then Prisma.
3. **The LLM never writes SQL.** Q&A uses only whitelisted read-only tools in `core/reports.ts`; `chatId` is injected by the runtime, never taken from LLM output or user input.
4. **Webhook does no heavy work.** Verify secret → tenancy/quota/rate gates → enqueue → 200 OK in <200 ms. All LLM/Whisper/DB work happens in workers.
5. **Quota and rate-limit gates run before enqueueing** — over-quota traffic must never cost LLM tokens.
6. **Money is `Decimal`, never float.** Currency stored with every amount. Soft delete only (`status = DELETED`).
7. **Idempotency:** transaction inserts guarded by unique `(chatId, rawMessageId)`; payment handling guarded by unique `telegram_payment_charge_id`.
8. **Silence rule:** non-transaction messages get no reply, no reaction, nothing.
9. **Every admin mutation writes an `AuditLog` row.** Admin auth: argon2 + TOTP, short-lived JWT + rotating refresh, RBAC per route.
10. Secrets only via zod-validated env; production logs never contain message text or amounts — ids and metadata only.
11. Group messages are untrusted input (prompt injection): message content is data, and the only effect an LLM output can have is creating/not creating a validated transaction.

## Workflow

- Follow `docs/phases.md` strictly, one phase at a time; a phase is done when its acceptance criteria and tests pass.
- The tenant isolation test suite (docs/testing.md §3) is CI-blocking — run it after touching anything in the data path.
- Fixtures in `tests/fixtures/messages.ts` before extraction logic; after any prompt change run `pnpm eval` and record results.
- Commands: `pnpm dev` (compose up + polling bot + worker), `pnpm test`, `pnpm eval`, `pnpm admin:create <email>`, `npx prisma migrate dev`.
- When unsure about grammY / DeepSeek / Gemini / Whisper / Telegram Stars API details, check current official docs — do not guess from memory.

## Module Boundaries

- `webhook/`, `bot/` — Telegram glue only, no business logic.
- `core/` — business logic; no Telegram, HTTP, or provider imports.
- `llm/` — provider adapters + prompts (in `llm/prompts/` as exported template functions); no DB access.
- `packages/db` — the only place Prisma is instantiated.
- `packages/shared/plans.ts` — single source of truth for plans/quotas/pricing.

## Language & UX Notes

- Users mix Uzbek, Russian, English, often in one message. Colloquial amounts: `120 ming` = 120,000; `50к` = 50,000; `1.5 млн` = 1,500,000.
- Bot replies come from `bot/replies.ts` in uz/ru/en, using the chat's configured language; Q&A answers in the language of the question.
- All date resolution ("kecha", "вчера") uses the **chat's timezone**, not the server's.
