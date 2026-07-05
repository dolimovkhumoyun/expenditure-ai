# Tenancy: Onboarding, Plans, Quotas, Billing, Abuse Control

## 1. Onboarding Flow

```
Bot added to a group (my_chat_member update)
→ upsert Chat (status ACTIVE, plan FREE)
→ register the adder as ChatMember role OWNER
→ seed default categories for the chat
→ post welcome message with inline setup:
   1) reply language: uz / ru / en
   2) default currency: UZS / USD / EUR / PLN
   3) timezone (default Asia/Tashkent, offer common options)
→ short "how it works" message with examples
→ set onboardedAt
```

- Members are created lazily on their first message (upsert User + ChatMember).
- Bot removed from group → `status = LEFT` (keep data 90 days, then hard-purge job).
- `/settings` (owner/admin only): change language, currency, timezone, manage categories.
- Private (1:1) chats: supported as a single-member "chat" — same model, personal budgeting.

## 2. Plans & Quotas

| Metric (per chat, per month) | FREE | PRO |
|---|---|---|
| Logged transactions | 300 | unlimited* |
| Voice minutes | 30 | 300 |
| Receipt photos | 30 | 300 |
| Q&A requests | 50 | 500 |
| History retention | 12 months | unlimited |

\* "unlimited" still capped by a hard abuse ceiling (e.g. 5,000/month) — enforced silently.

Rules:
- Quota check happens in the **webhook tenancy middleware, before enqueueing** — over-quota messages must not cost LLM tokens.
- On hitting a quota: one polite notice per day max ("Free limit reached — /plan to upgrade"), then silence.
- Per-chat `QuotaOverride` (set from admin panel) beats plan defaults.
- Defaults live in `packages/shared/plans.ts` — single source of truth.

## 3. Rate Limiting & Abuse

- Token bucket in Redis: per chat (e.g. 20 msgs/min processed) and per user (10 msgs/min). Excess messages are silently dropped from the pipeline (chat continues normally — the bot just doesn't process the flood).
- Global circuit breaker: if daily LLM spend exceeds `GLOBAL_DAILY_BUDGET_USD`, pause non-essential processing (Q&A first, then receipts/voice), alert operator.
- Automatic suspension triggers (configurable): sustained flooding, repeated Whisper abuse (long non-speech audio), banned user activity. Suspension sets `Chat.status = SUSPENDED` + reason; operator reviews in admin panel.
- `User.isBanned` (global): messages from banned users are ignored across all chats.

## 4. Billing — Telegram Stars

- `/plan` command → shows current plan, usage this month, and an upgrade button.
- Upgrade flow: `sendInvoice` with Stars currency (`XTR`) → `pre_checkout_query` (validate chat, amount) → `successful_payment` → create `Subscription` (30 days), set `plan = PRO`.
- Store `telegram_payment_charge_id` (unique) for idempotency and refunds.
- Repeatable worker job (daily): expire subscriptions past `expiresAt` → downgrade to FREE → notify chat once.
- Refund handling: admin panel action → Telegram `refundStarPayment` → revert plan, audit log.
- Keep pricing in `packages/shared/plans.ts` (e.g. PRO = X Stars / month; decide exact number later).

## 5. Chat Lifecycle States

| Status | Behavior |
|---|---|
| ACTIVE | Full processing per plan |
| SUSPENDED | Webhook acks and drops everything; one-time notice with support contact |
| LEFT | No processing; data purge after 90 days |
