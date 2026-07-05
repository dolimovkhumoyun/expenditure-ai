# Security, Privacy & Non-Functional Requirements

## 1. Tenant Isolation (highest priority)

- Every tenant-scoped query goes through the chatId-required Prisma extension / scoped repositories (database.md §3). Cross-tenant reads are only possible via the admin API's `adminPrisma`.
- Q&A report tools receive `chatId` from the runtime context — never from LLM output or user input.
- Inline button callback data includes chatId + messageId and is verified against the callback's actual chat before acting.
- Mandatory tests: cross-tenant isolation suite (testing.md §3) must pass in CI before any release.

## 2. Bot & Pipeline Security

- Webhook verified via `X-Telegram-Bot-Api-Secret-Token`; reject otherwise. Server only accepts Telegram traffic on the webhook path.
- No raw SQL from LLM output, ever. All DB access via Prisma with typed inputs.
- Prompt-injection stance: group messages are untrusted input. The extraction prompt must instruct the model to treat message content purely as data; regardless, output is only ever parsed against strict zod schemas — arbitrary instructions in messages cannot trigger any action beyond creating/not creating a transaction.
- Voice/photo files processed in memory or temp dir, deleted after processing; media is never stored.
- Rate limiting + quotas enforced before enqueue (tenancy.md §2–3).
- Payments: validate `pre_checkout_query` server-side; `telegram_payment_charge_id` unique constraint for idempotency.

## 3. Admin Panel Security

- No self-registration; accounts seeded by CLI. Mandatory TOTP 2FA.
- argon2id password hashing; login rate limiting + lockout.
- Short-lived JWT (15 min) + httpOnly, Secure, SameSite=Strict refresh cookie; refresh rotation with reuse detection.
- RBAC enforced server-side per route (SUPERADMIN / SUPPORT).
- Full audit logging of every mutation; audit log is append-only.
- Serve on separate subdomain; recommend IP allowlist or VPN in production.
- Standard headers: CSP, HSTS, X-Content-Type-Options; CORS locked to the admin origin.

## 4. Privacy & Data Protection

- Financial data is sensitive: minimize what's stored — no media, `rawText` only (needed for corrections/support).
- Production logs contain ids and metadata, never message text or extracted amounts; full payloads only in the dead-letter queue (admin-visible, auto-purged after 30 days).
- Secrets only via env (zod-validated at boot); never logged.
- Data lifecycle: chat leaves → purge after 90 days; FREE plan history retention 12 months (older tx aggregated into monthly summaries, then soft-purged); chat owner can request full export (admin action, CSV) and deletion.
- Postgres backups: daily `pg_dump`, encrypted at rest, 30-day retention, restore procedure documented and tested.

## 5. Non-Functional Requirements

- Webhook ack < 200 ms; text expense confirmation within ~5 s; voice/photo within ~15 s (queue latency included).
- Workers idempotent: processing keyed by Telegram `update_id`; redelivery must not create duplicate transactions (unique guard on `(chatId, rawMessageId)` for inserts).
- Graceful shutdown: stop taking jobs, finish in-flight, close pools.
- Observability: pino JSON logs w/ correlation id = update id; Sentry for errors; Prometheus metrics (queue depth, job duration, LLM latency/cost, quota rejections).
- Global circuit breaker on `GLOBAL_DAILY_BUDGET_USD` (tenancy.md §3).
- Target scale for v1 architecture: 10k chats / 100k messages/day on one VPS + horizontal workers; Postgres and Redis vertical headroom beyond that.
