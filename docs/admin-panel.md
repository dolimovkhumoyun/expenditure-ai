# Admin Panel Requirements

Operator-facing web application for managing the product. **Not visible to end users** — end users interact only via Telegram.

## 1. Stack & Placement

- React 18 + Vite + TypeScript SPA (`apps/admin-web`), TanStack Query, Tailwind.
- Talks to `apps/server` REST API under `/admin/api/*`.
- Served behind nginx on a separate subdomain (e.g. `admin.example.com`); optionally IP-allowlisted.

## 2. Authentication & Authorization

- Admin accounts (`AdminUser`) are created via CLI seed script — **no self-registration**.
- Login: email + password (argon2) + mandatory TOTP 2FA.
- Sessions: short-lived JWT access token (15 min) + httpOnly refresh cookie; logout revokes refresh.
- Roles:
  - `SUPERADMIN` — everything, including admin-user management, refunds, quota overrides.
  - `SUPPORT` — read everything, suspend/activate chats, reply to support tickets; no billing mutations, no admin management.
- Brute-force protection: login rate limit + lockout after 10 failures.
- **Every mutation writes to `AuditLog`** (who, what, target, before/after payload).

## 3. Features by Page

### 3.1 Dashboard
- KPIs: total chats (active/suspended), new chats (7/30d), transactions today, DAU chats, LLM spend today/this month vs `GLOBAL_DAILY_BUDGET_USD`, queue depth & dead-letter count, error rate (Sentry link).
- Spend-by-provider chart (DeepSeek / Gemini / Whisper), 30 days.

### 3.2 Chats
- Table: id, title, plan, status, members, tx this month, LLM cost this month, created. Filters: status, plan, search by title/id. Sort by cost/activity.
- Chat detail:
  - Profile: settings (language/currency/tz), members with roles, onboarding date.
  - Usage: current month counters vs quota, 6-month history chart.
  - Transactions: read-only browser (see 3.4) pre-filtered to the chat.
  - Subscriptions/payment history.
  - **Actions:** Suspend (with reason, notifies chat) / Activate; set `QuotaOverride`; change plan manually (comp); send service message to the chat; export chat data (CSV); schedule data deletion.

### 3.3 Users
- Table: id, name, username, chats count, tx count, created. Search by username/id.
- Detail: memberships, activity. **Actions:** global ban / unban (with reason).

### 3.4 Transactions (read-only)
- Cross-tenant browser for support/debugging: filters by chat, user, date, category, status, source, min/max amount; shows extraction confidence and `rawText`.
- No editing of user financial data from the panel (corrections happen in Telegram by the payer). Exception: SUPERADMIN may soft-delete an obviously abusive record (audited).

### 3.5 Usage & Costs
- Per-chat monthly usage table (sortable by cost) — spot expensive tenants.
- Token/cost breakdown per operation (classify/extract/vision/transcribe/qa).
- Dead-letter queue viewer: failed jobs with payload + error, retry/discard buttons.

### 3.6 Billing
- Subscriptions list: chat, plan, stars amount, start/expiry, charge id.
- Actions (SUPERADMIN): refund via `refundStarPayment`, extend/comp subscription.
- Revenue chart (Stars/month).

### 3.7 Broadcast
- Compose service announcement (per-language versions uz/ru/en) → target: all active chats / plan filter → preview → send via queue (throttled to respect Telegram limits ~25 msgs/s) → delivery report.

### 3.8 Audit Log
- Filterable table of all admin actions. Immutable (no delete API).

## 4. Admin API Conventions

- REST under `/admin/api/v1/*`, zod-validated request/response schemas shared from `packages/shared` (generate a typed client for the SPA).
- Pagination: cursor-based, `limit` ≤ 100.
- All list endpoints support `?format=csv` export where noted.
- Errors: RFC 7807 problem+json.
- The admin API uses the explicit `adminPrisma` client (cross-tenant allowed); every mutation route composes with the `audit()` middleware.

## 5. Support Workflow (v1-light)

- `/support <message>` command in Telegram → creates a dead-simple `SupportTicket` row (chatId, userId, text, status OPEN) → visible in admin panel with a reply box → reply is delivered by the bot into the chat as "Support: ...".
- Full ticketing (assignments, SLAs) is backlog — keep v1 minimal.

## 6. Non-Functional

- Admin panel availability is not user-critical — deploy simplicity beats HA.
- All admin pages must work acceptably at 10k chats (pagination, server-side filtering — no "load all" endpoints).
- Playwright smoke tests: login (with TOTP), suspend chat, quota override, broadcast dry-run.
