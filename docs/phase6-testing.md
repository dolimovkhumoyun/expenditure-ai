# Phase 6–7 — Manual Test Guide (Quotas, Rate Limits, Q&A, Admin Panel)

A practical checklist to configure the stack and exercise every Phase 6 feature end‑to‑end from a real
Telegram chat. Assumes Phases 0–5 already work (logging text / voice / receipts).

> **Phase 7 (admin panel)** manual testing is in [§7](#7-phase-7--admin-panel-manual-test): operator
> login (password + TOTP), the 8 SPA pages, suspend/activate/override/ban/service‑message/export, the
> DLQ viewer, the audit log, and the `/support` ticket round‑trip.

---

## 1. What to configure

### 1.1 Services (Docker)

```bash
docker compose up -d        # postgres:16 + redis:7 (both needed for Phase 6)
docker compose ps           # both should be "healthy"
```

Redis is now load‑bearing: rate limiting, the quota‑notice throttle, and the global daily‑budget
breaker all live in Redis. If Redis is down, these **fail open** (nothing is blocked) — so for testing,
make sure Redis is actually up.

### 1.2 Environment (`.env`)

Copy `.env.example` → `.env` and fill in:

| Var | Needed for | Notes |
|---|---|---|
| `BOT_TOKEN` | everything | from @BotFather |
| `DATABASE_URL` | everything | default points at the compose Postgres |
| `REDIS_URL` | quotas / rate limit / budget / Q&A | default `redis://localhost:6379` |
| `DEEPSEEK_API_KEY` | text logging **and Q&A** | Q&A uses DeepSeek tool‑calling |
| `GEMINI_API_KEY` | receipt‑quota test | only if testing the `receipts` counter |
| `OPENAI_API_KEY` | voice‑quota test | Whisper; only if testing `voiceMinutes` |
| `GLOBAL_DAILY_BUDGET_USD` | budget breaker | default `10`; lower it to test (see §4.4) |

> Plan quotas (FREE = 300 tx / 30 voice min / 30 receipts / 50 Q&A) are **not** env vars — they live in
> `packages/shared/src/plans.ts`. Don't edit them to test; use a `QuotaOverride` row instead (§4.1).

### 1.3 Database

```bash
pnpm prisma:migrate         # apply schema
pnpm db:seed                # categories template + admin user
```

### 1.4 Run

```bash
pnpm dev                    # compose up + polling bot + worker
```

Add the bot to a Telegram **group** and complete onboarding (language / currency / timezone). Log one
expense (e.g. `такси 25000`) to confirm the base pipeline works.

### 1.5 Handy inspection commands

```bash
# Find your chat id + plan (the group id is negative)
docker exec -it budget-postgres psql -U budget -d budget -c \
  'SELECT id, title, plan, status FROM "Chat";'

# See this month's usage counters
docker exec -it budget-postgres psql -U budget -d budget -c \
  'SELECT "chatId", period, transactions, "voiceMinutes", receipts, "qaRequests", "costUsd" FROM "Usage";'

# Redis: rate‑limit buckets, notice throttle, daily spend
docker exec -it budget-redis redis-cli KEYS '*'
```

Keep a terminal on the `pnpm dev` logs — gated messages log ids/metadata (never text), e.g.
`gated before enqueue`, `rate limited — dropped`. Worker logs `processing message`, `transaction
stored`, `qa answered`, `job completed` / `job failed`.

### Queue dashboard (Bull Board)

For a web UI of the `messages` queue — waiting / active / completed / failed jobs with their payloads,
timings, failure reasons, and retry/remove buttons:

```bash
pnpm queue:ui        # http://localhost:3010  (set QUEUE_UI_PORT to change)
```

Only needs Redis running. This is the interactive alternative to the raw `redis-cli` inspection below.

---

## 2. Quick reference: how each feature is triggered

| Feature | How to trigger |
|---|---|
| Transaction quota | send normal expense messages until the monthly `transactions` limit |
| Voice / receipt quota | send voice notes / receipt photos until `voiceMinutes` / `receipts` limit |
| Q&A quota | ask questions until the `qaRequests` limit |
| Quota notice (once/day) | exceed any quota twice — 1st = notice, 2nd = silent |
| Rate limit | send a burst of >20 messages in under a minute |
| Global budget breaker | trip `GLOBAL_DAILY_BUDGET_USD` (§4.4) → Q&A / voice / receipts pause, text still logs |
| Q&A | `/ask <question>`, @mention the bot, or reply to a bot message |

---

## 3. Testing Q&A (the headline feature)

**Requires `DEEPSEEK_API_KEY`.** First log a few expenses so there's data:

```
еда 50000
такси 25000
продукты 120 ming
```

Then ask, using any of the three triggers:

- `/ask сколько мы потратили на еду в этом месяце?`
- `@your_bot_username how much did we spend on transport?`
- **reply** to any of the bot's own messages with `а всего сколько?`

Expected:
- The bot replies with a number **in the language of the question**.
- The answer reflects **only this chat's data** (see the isolation check below).
- `"qaRequests"` in the `Usage` table increments by 1 per question.
- Non‑question chatter (e.g. `спасибо`) gets **no** reply (silence rule) unless it's a reply‑to‑bot /
  mention / `/ask` — those are always treated as questions.

**Cross‑tenant isolation (important):** add the bot to a **second** group, log different expenses there,
and ask the same question in each. Each answer must only ever include its own group's numbers. (This is
also covered automatically by `apps/worker/src/qa.test.ts`.)

**Q&A trigger nuance:** a reply to the bot's **Fix** prompt is still treated as a correction, not a
question — replying `1500` to fix an amount edits the transaction, it does not run Q&A.

---

## 4. Testing quotas without sending hundreds of messages

Real FREE limits are large (300 tx, 50 Q&A). To hit them fast, insert a **`QuotaOverride`** row for your
chat — the gate reads it and it beats the plan default. (This is the same table the admin panel will
write in Phase 7; here we insert it by hand.)

### 4.1 Force a tiny quota

Replace `<CHAT_ID>` with your negative group id from §1.5:

```bash
docker exec -it budget-postgres psql -U budget -d budget -c \
'INSERT INTO "QuotaOverride" ("chatId","transactions","voiceMinutes","receipts","qaRequests","reason")
 VALUES (<CHAT_ID>, 2, 1, 1, 2, ''manual phase6 test'')
 ON CONFLICT ("chatId") DO UPDATE SET
   transactions=2, "voiceMinutes"=1, receipts=1, "qaRequests"=2;'
```

Now the chat is capped at 2 transactions, 1 voice minute, 1 receipt, 2 Q&A requests **per month**.

### 4.2 Quota block + once‑per‑day notice

1. Send `кофе 10000`, then `обед 30000` → both log (2/2 used).
2. Send `ужин 50000` → **quota block**: you get **one** notice like *“Monthly plan limit reached 🚫
   Upgrade with /plan.”* and it is **not** enqueued (no LLM cost). Logs show `gated before enqueue`.
3. Send `завтрак 15000` → **silent** (no reply) — the notice is throttled to once per day.

To re‑test the notice the same day, clear the throttle key:

```bash
docker exec -it budget-redis redis-cli DEL "notice:<CHAT_ID>:$(date -u +%F)"
```

### 4.3 Voice / receipt / Q&A quotas

Same idea against the tiny override: 2 Q&A questions answer, the 3rd is gated; the 2nd voice note / 2nd
receipt in the month is gated (cap 1 each). Remember voice consumes `duration/60` minutes.

### 4.4 Global daily‑budget breaker

The breaker pauses **non‑essential** work (Q&A → receipts → voice) but never text logging. Two ways to
trip it:

**A. Lower the budget** in `.env` and restart:
```
GLOBAL_DAILY_BUDGET_USD=0.0001
```
Log one expense (any LLM call adds cost to today's counter), then:
- `/ask ...` → **silently dropped** (budget); logs show `reason: 'budget'`.
- a receipt photo / voice note → also dropped.
- a plain expense like `такси 5000` → **still logs** (essential).

**B. Force the counter directly** (no restart), then test as above:
```bash
docker exec -it budget-redis redis-cli SET "spend:$(date -u +%F)" 999
```

Reset by deleting the key or restoring `GLOBAL_DAILY_BUDGET_USD`:
```bash
docker exec -it budget-redis redis-cli DEL "spend:$(date -u +%F)"
```

### 4.5 Clean up the test override

```bash
docker exec -it budget-postgres psql -U budget -d budget -c \
  'DELETE FROM "QuotaOverride" WHERE "chatId" = <CHAT_ID>;'
```

---

## 5. Testing rate limiting

Defaults (in `plans.ts`): **20 messages/min per chat**, **10/min per user**. The bucket refills
continuously, so the fastest test is a quick burst:

1. Rapidly send ~15 short messages from one user within a few seconds.
2. Once the user bucket empties, further messages are **silently dropped from the pipeline** — no reply,
   no processing. Logs show `rate limited — dropped`.
3. The chat itself keeps working — wait a few seconds (bucket refills) and the next message processes
   normally.

Inspect the buckets:
```bash
docker exec -it budget-redis redis-cli KEYS 'rl:*'          # rl:chat:<id>, rl:user:<id>
```

To reset immediately instead of waiting for refill:
```bash
docker exec -it budget-redis redis-cli DEL "rl:user:<YOUR_TELEGRAM_USER_ID>" "rl:chat:<CHAT_ID>"
```

> Note: button taps (callback queries) are **not** rate‑limited, so inline buttons never appear dead.

---

## 6. Automated checks (no Telegram needed)

```bash
pnpm -r typecheck
pnpm lint
pnpm test          # 129 tests incl. quota gate, Q&A tool loop + isolation, tenancy suite, admin API
pnpm test:e2e      # Playwright admin smoke — needs `pnpm exec playwright install chromium` + PG/Redis up
```

Key Phase 6 test files:
- `apps/server/src/core/quota.test.ts` — limit resolution, monthly check, budget breaker.
- `apps/worker/src/qa.test.ts` — tool‑calling loop, `qaRequests` billing, **cross‑tenant isolation**.

Key Phase 7 test files:
- `apps/server/src/admin/admin.integration.test.ts` — login (password+TOTP), **RBAC matrix**
  (SUPPORT vs SUPERADMIN), login lockout, refresh‑token rotation + reuse detection, and an
  `AuditLog` row per mutation. DB‑backed; auto‑skips if Postgres is unreachable.
- `tests/e2e/admin.spec.ts` — Playwright smoke: login → suspend (reason) → bot ignores the chat
  (status `SUSPENDED`) → activate → quota override → audit trail shows all three.

---

## 7. Phase 7 — Admin Panel (manual test)

The operator console is a separate React SPA (`apps/admin-web`) talking to the admin REST API in
`apps/server` under `/admin/api/v1`. End users never see it — it's operator‑only.

### 7.1 Configure

The Phase 7 migration adds three tables (`LlmUsage`, `AdminSession`, `SupportTicket`) — `pnpm
prisma:migrate` (§1.3) applies them. New `.env` vars (all **optional in dev**, **required in
production**):

| Var | Purpose | Dev default |
|---|---|---|
| `ADMIN_JWT_SECRET` | signs access tokens | a dev fallback is used if unset |
| `ADMIN_REFRESH_SECRET` | signs refresh tokens | a dev fallback is used if unset |
| `ADMIN_WEB_ORIGIN` | CORS origin (prod) | reflects the request in dev |
| `ADMIN_ACCESS_TTL` | access‑token lifetime | `15m` |
| `ADMIN_REFRESH_TTL_DAYS` | refresh/session lifetime | `30` |
| `ADMIN_LOGIN_MAX_FAILURES` | lockout threshold | `10` |

### 7.2 Create an operator (TOTP enrollment)

```bash
pnpm admin:create ops@example.com            # SUPERADMIN (default)
pnpm admin:create help@example.com --support # SUPPORT role
```

It hashes the password (prompt or `ADMIN_PASSWORD` env) and prints a **QR code** — scan it into an
authenticator app (Google Authenticator, 1Password, …). Re‑run with `--reset-totp` to re‑enroll.

> The **seeded** admin (`admin@example.com` / `change-me-in-dev`, from `pnpm db:seed`) ships with a
> fixed dev TOTP secret `JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP` — add it to your authenticator via
> "enter a setup key" to log in without running `admin:create`.

### 7.3 Run the panel

```bash
pnpm dev   # compose + worker + server (admin API on :3000) + SPA on :5173 (proxies /admin/api → :3000)
```

`pnpm dev` now runs the SPA too. To run just the panel against an already‑running server:
`pnpm --filter @budget/admin-web dev`.

Open http://localhost:5173 → enter email, password, and the current 6‑digit TOTP code → Dashboard.

- Wrong password **or** wrong TOTP → generic *“Invalid credentials”* (never reveals which factor).
- 10 failed attempts for one email → **locked out** (HTTP 429) until the counter TTL expires.

### 7.4 Walk the eight pages

| Page | What to verify |
|---|---|
| **Dashboard** | KPIs (active/suspended chats, new 7/30d, tx today, DAU, spend today vs budget, month spend, queue depth, DLQ). The **spend‑by‑provider** chart needs `LlmUsage` rows — log a few text/voice/receipt messages first so DeepSeek/Gemini/Whisper cost appears. |
| **Chats** | Filter by status/plan, search by title/id, sort by newest/activity/cost. Click a row → detail. |
| **Chat detail** | Profile + quota meters vs plan + usage history + members + subscriptions, plus the actions in §7.5. |
| **Users** | Search; **ban/unban** with a reason. (The flag is set + audited; pipeline enforcement is a later pass.) |
| **Transactions** | Cross‑tenant read‑only browser; filter by chat/status/source; shows confidence + `rawText`. SUPERADMIN sees a **soft‑delete** action. |
| **Usage · DLQ** | Per‑chat monthly cost table, per‑operation token/cost breakdown, and the **dead‑letter queue** viewer (§7.6). |
| **Audit Log** | Every mutation below appears here with operator, action, target, and payload. Filter by action/target. |

### 7.5 Chat actions (and confirming the bot obeys)

From a chat's detail page:

1. **Suspend** (reason required) → the group receives a suspension notice, and the chat's status flips to
   `SUSPENDED`. **Confirm the bot goes silent:** send `такси 5000` in that Telegram group — no reply, no
   transaction (the tenancy gate drops non‑ACTIVE chats). An `AuditLog` `chat.suspend` row is written.
2. **Activate** → status back to `ACTIVE`; the same message now logs again.
3. **Quota override** (SUPERADMIN) → writes a `QuotaOverride` row (same one you inserted by hand in §4);
   verify the quota meters update.
4. **Change plan** (SUPERADMIN) → FREE↔PRO comp.
5. **Service message** → arbitrary text is delivered into the chat by the bot.
6. **Export CSV** → downloads the chat's transactions.

A **SUPPORT** operator can suspend/activate + service‑message + reply tickets, but the quota‑override and
plan buttons are hidden, and the corresponding API calls return **403**.

### 7.6 Dead‑letter queue

To create a poison job: set `DEEPSEEK_API_KEY` to an invalid value, restart, and send an expense — the
worker fails all 3 attempts and the job lands in the failed set. It appears in **Usage · DLQ** with its
payload + error; **retry** re‑enqueues it, **discard** drops it (both audited). (The Bull Board UI from
§1 — `pnpm queue:ui` — shows the same jobs.)

### 7.7 Support tickets

In Telegram: `/support the receipt scan failed` → the bot confirms receipt and opens a `SupportTicket`.
It shows on the (support inbox) API; replying delivers **“💬 Support: …”** into the chat and marks the
ticket `REPLIED` (audited). Sending `/support` with no text shows a usage hint.

### 7.8 Sessions & inspection

- Access tokens are short‑lived (`15m`); the SPA silently refreshes via the httpOnly cookie, so an idle
  tab stays logged in. **Sign out** revokes the whole refresh family.
- Inspect the new tables:

```bash
docker exec -it budget-postgres psql -U budget -d budget -c \
  'SELECT "adminUserId", action, "targetType", "targetId", "createdAt" FROM "AuditLog" ORDER BY id DESC LIMIT 20;'
docker exec -it budget-postgres psql -U budget -d budget -c \
  'SELECT period, provider, operation, "costUsd" FROM "LlmUsage" ORDER BY id DESC LIMIT 20;'
docker exec -it budget-postgres psql -U budget -d budget -c \
  'SELECT id, "chatId", status, reply FROM "SupportTicket" ORDER BY id DESC;'
```

---

## 8. Troubleshooting

| Symptom | Likely cause |
|---|---|
| Q&A never answers | `DEEPSEEK_API_KEY` missing/invalid, or the budget breaker is tripped (§4.4) |
| Nothing is ever blocked | Redis down → gates fail open; check `docker compose ps` |
| Quota block but no notice | Notice already sent today — clear `notice:<CHAT_ID>:<date>` (§4.2) |
| Override seems ignored | Wrong `chatId` (must be the negative group id), or wrong month — usage is per `YYYY-MM` |
| Reply‑to‑bot edits a tx instead of asking | That message was a **Fix** prompt reply (correction), which is intentional |
| Admin login always fails | Wrong TOTP window (device clock drift), or TOTP not enrolled — re‑run `admin:create --reset-totp` |
| SPA calls 401 in a loop | Server not on :3000, or the refresh cookie was cleared — sign in again |
| Suspended chat still replies | Wrong chat suspended, or a stray worker on an old build — see the stray‑worker note in toolchain quirks |
| Spend‑by‑provider chart empty | No `LlmUsage` yet — log a text/voice/receipt message to generate cost rows |
