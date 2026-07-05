# Architecture

## 1. Tech Stack

| Layer | Choice | Notes |
|---|---|---|
| Runtime | Node.js 22 LTS, TypeScript (strict), pnpm workspaces (monorepo) | |
| HTTP server | Fastify | Telegram webhook + admin REST API |
| Telegram framework | grammY | Webhook mode in prod, polling in dev |
| Queue | BullMQ + Redis | All message processing is async |
| Database | PostgreSQL 16 | Multi-tenant, chatId-scoped |
| ORM / migrations | Prisma | Tenancy guard via client extension |
| Validation | zod | LLM outputs, API inputs, env config |
| Admin frontend | React 18 + Vite + TypeScript, TanStack Query, Tailwind | SPA served separately |
| Admin auth | Email+password (argon2) + TOTP 2FA, short-lived JWT + refresh | Operator accounts only |
| LLM (text) | DeepSeek-V3 (`deepseek-chat`) via OpenAI-compatible SDK | classify / extract / Q&A |
| LLM (vision) | Gemini 2.5 Flash (Qwen-VL fallback) | Receipt photos |
| Speech-to-text | OpenAI Whisper API | uz / ru / en incl. code-switching |
| Payments | Telegram Stars | Pro plan subscriptions |
| Logging | pino (JSON), correlation id = update id | |
| Errors/metrics | Sentry + simple Prometheus metrics endpoint | |
| Testing | vitest, supertest (API), Playwright (admin smoke) | |
| Deployment | Docker Compose: server, worker, admin-web (nginx), postgres, redis | Single VPS to start; workers scale horizontally |

**Design rule:** LLM providers behind interfaces (`LlmProvider`, `VisionProvider`, `TranscriptionProvider`). Business logic never imports a concrete provider.

## 2. System Architecture

```
                    ┌────────────────────────────────────────┐
Telegram ──webhook──►  apps/server (Fastify)                 │
                    │   • verify secret token                │
                    │   • tenancy middleware:                │
                    │     load/create Chat, status check,    │
                    │     plan/quota check, rate limit       │
                    │   • enqueue job → fast 200 OK          │
                    │                                        │
Admin SPA ──HTTPS──►│   • /admin/api (JWT + 2FA, RBAC)      │
(apps/admin-web)    └───────────────┬────────────────────────┘
                                    │ BullMQ (Redis)
                                    ▼
                    ┌────────────────────────────────────────┐
                    │  apps/worker                           │
                    │   route by type:                       │
                    │    text ──────────────► classify       │
                    │    voice → Whisper ───► classify       │
                    │    photo → Vision LLM ► extract JSON   │
                    │   classify → extract → zod validate    │
                    │   → Prisma insert (chatId scoped)      │
                    │   → confirmation reply / clarification │
                    │   → usage increment                    │
                    └───────────────┬────────────────────────┘
                                    ▼
                        PostgreSQL          Redis
                   (tenant data, usage,   (queue, rate
                    billing, audit)        limit buckets)
```

Key properties:
- **Webhook handler does no heavy work** — ack in <200 ms, everything else in workers (Whisper/vision take 5–15 s).
- **Every DB query is chatId-scoped** — enforced centrally (see database.md §3), not by discipline.
- Workers are stateless → horizontal scaling by adding worker containers.

## 3. Monorepo Layout

```
apps/
  server/                  # Fastify: webhook + admin API
    src/
      index.ts
      webhook/
        route.ts           # secret check → tenancy middleware → enqueue
        tenancy.ts         # load/create chat, status/quota/rate-limit gate
      admin/
        auth/              # login, TOTP, refresh, RBAC middleware
        routes/
          chats.ts         # list/detail/suspend/activate/quota override
          users.ts
          transactions.ts  # read-only browser
          usage.ts         # LLM spend, quotas
          billing.ts
          broadcast.ts
          audit.ts
      plugins/             # sentry, metrics, zod-openapi
  worker/
    src/
      index.ts             # BullMQ workers + graceful shutdown
      processors/
        message.ts         # text/voice/photo pipeline
        broadcast.ts
        billing.ts         # subscription expiry checks (repeatable job)
      llm/
        provider.ts        # interfaces
        deepseek.ts  gemini.ts  whisper.ts
        prompts/           # classify.ts  extract.ts  receipt.ts  qa.ts
      core/
        classifier.ts  extractor.ts
        transactions.ts    # create/update/soft-delete (business logic)
        reports.ts         # whitelisted read-only Q&A tools
        qa.ts
        onboarding.ts      # bot-added-to-group flow
        quotas.ts
      bot/
        replies.ts         # i18n uz/ru/en
        keyboards.ts       # inline buttons (fix/delete/settings/plans)
        commands.ts        # /start /help /settings /month /undo /plan
        callbacks.ts
  admin-web/
    src/
      pages/               # Dashboard, Chats, ChatDetail, Users,
                           # Transactions, Usage, Billing, Broadcast,
                           # AuditLog, Login
      api/                 # typed client (openapi-generated or manual)
      components/
packages/
  db/                      # Prisma schema, client + tenancy extension, seeds
  shared/                  # zod schemas, types, constants (plans, quotas)
docs/                      # these documents
docker-compose.yml
```

Boundaries:
- `bot/` and `webhook/` — Telegram glue only, no business logic.
- `core/` — business logic, no Telegram or HTTP imports.
- `llm/` — provider adapters + prompts, no DB access.
- `packages/db` — the only place Prisma is instantiated.

## 4. Message Flow (happy path, text)

1. Telegram POSTs update → server verifies `X-Telegram-Bot-Api-Secret-Token`.
2. Tenancy middleware: find Chat by id → if missing and update is "bot added" → onboarding; if `SUSPENDED` → ignore (or send one notice); check rate limit and monthly quota.
3. Enqueue `{updateId, chatId, payload}` → 200 OK.
4. Worker: pre-filters (length, digits heuristic, bot's own msg) → classify → if transaction → extract → zod → insert with `chatId` → confirmation message with Fix/Delete buttons → increment `Usage`.
5. Failures → BullMQ retry (max 3, exponential backoff); poison messages → dead-letter queue, visible in admin panel.
