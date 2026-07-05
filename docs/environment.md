# Environment Variables

Validated at boot by a zod config module (`packages/shared/config.ts`); the app fails fast with a clear error on missing/malformed values. Ship `.env.example`; never commit `.env`; secrets never appear in logs.

```
# ── Telegram ─────────────────────────────────────────────
BOT_TOKEN=
WEBHOOK_URL=                    # prod only
WEBHOOK_SECRET=                 # X-Telegram-Bot-Api-Secret-Token

# ── Data stores ──────────────────────────────────────────
DATABASE_URL=                   # postgres
REDIS_URL=

# ── LLM providers ────────────────────────────────────────
DEEPSEEK_API_KEY=               # text: classify / extract / qa
GEMINI_API_KEY=                 # vision: receipts
OPENAI_API_KEY=                 # whisper
OPENAI_BASE_URL=                # optional, default https://api.openai.com/v1
WHISPER_MODEL=whisper-1         # optional, speech-to-text model

# ── Product defaults ─────────────────────────────────────
DEFAULT_TIMEZONE=Asia/Tashkent
DEFAULT_CURRENCY=UZS
CONFIDENCE_THRESHOLD=0.7        # below → PENDING + clarification
VOICE_MAX_SECONDS=120           # reject voice notes longer than this
GLOBAL_DAILY_BUDGET_USD=10      # circuit breaker (tenancy.md §3)
SHOW_TYPING_INDICATOR=true      # show "typing…" while processing (set false to disable)

# ── Admin panel ──────────────────────────────────────────
ADMIN_JWT_SECRET=
ADMIN_REFRESH_SECRET=
ADMIN_WEB_ORIGIN=               # CORS origin, e.g. https://admin.example.com

# ── Ops ──────────────────────────────────────────────────
NODE_ENV=                       # development | production
SENTRY_DSN=                     # optional in dev
LOG_LEVEL=info
```

Notes:
- Plan/quota numbers are **not** env vars — they live in `packages/shared/plans.ts` (versioned, tested). Only the global budget breaker is env-tunable.
- Admin users are seeded via CLI (`pnpm admin:create <email>`), not env.
