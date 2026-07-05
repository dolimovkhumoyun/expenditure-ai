# Family Budget Bot — Documentation Index

**Version:** 2.0 · **Date:** 2026-07-04 · **Status:** Ready for implementation
**Scope:** Multi-tenant product — any Telegram group can add the bot.

## Project Overview

A Telegram bot that any family/group can add to their chat to automatically track shared expenses. Group members write about spending naturally — as text, voice messages, or photos of receipts — in **Uzbek, Russian, or English** (often mixed). The bot detects expense-related messages, extracts structured data using an LLM, stores transactions in PostgreSQL (scoped per chat), and answers questions about spending. An **admin panel** lets the operator manage chats, users, quotas, and support.

### Goals
- Zero-friction expense logging: members just chat normally.
- Self-service onboarding: add the bot → pick language/currency → it works.
- Accurate, validated, traceable, **tenant-isolated** transaction records.
- Natural-language reports and queries in uz/ru/en.
- Operator control: quotas, suspension, usage/cost visibility, support tooling via admin panel.
- Sustainable unit economics: free tier with quotas, paid tier via Telegram Stars.

### Non-Goals (v1 product)
- No bank/card integrations.
- No web app for end users (Telegram is the only user interface; web is admin-only).
- No fiat payment providers (Telegram Stars only initially).

## System Components

| Component | Description |
|---|---|
| **Bot service** (`apps/server`) | Fastify HTTP server: Telegram webhook + admin REST API |
| **Worker** (`apps/worker`) | BullMQ workers: Whisper / vision / LLM pipeline, DB writes, replies |
| **Admin panel** (`apps/admin-web`) | React SPA for the operator: chats, users, usage, billing, support |
| **Shared packages** (`packages/db`, `packages/shared`) | Prisma client, zod schemas, types |
| PostgreSQL | Source of truth, tenant-scoped |
| Redis | BullMQ queue + rate limiting |

## Document Map

| File | Contents |
|---|---|
| `architecture.md` | Tech stack, system architecture, monorepo layout, message flow |
| `database.md` | Multi-tenant PostgreSQL schema (Prisma), data rules |
| `llm-pipeline.md` | Classification, extraction, receipts, voice, Q&A, confirmation UX |
| `tenancy.md` | Onboarding, quotas, plans, billing (Telegram Stars), abuse control |
| `admin-panel.md` | Admin panel requirements: features, API, auth, audit |
| `security.md` | Tenant isolation, admin security, privacy, non-functional reqs |
| `testing.md` | Test corpus, tenancy isolation tests, eval requirements |
| `phases.md` | Implementation phases 0–9 with acceptance criteria |
| `environment.md` | Environment variables reference |
| `CLAUDE.md` | Working instructions for Claude Code (place in repo root) |

## How to Use with Claude Code

1. `CLAUDE.md` goes in the repo root; everything else in `docs/`.
2. Work strictly phase by phase from `phases.md`; each phase ends with passing tests.
3. Phases 0–5 build the core bot (already multi-tenant at the schema level); 6 hardens tenancy/quotas; 7 adds the admin panel; 8 billing; 9 production.
