/**
 * Single source of truth for plans, quotas, and pricing (CLAUDE.md; docs/tenancy.md §2).
 * These are NOT env vars — they are versioned and tested here. Quota gates (Phase 6) and billing
 * (Phase 8) read from this module; do not duplicate these numbers elsewhere.
 */

export type PlanId = 'FREE' | 'PRO';

export interface PlanQuota {
  /** Logged transactions per chat per month. `null` = unlimited (subject to abuse ceiling). */
  transactions: number | null;
  /** Voice minutes per chat per month. */
  voiceMinutes: number;
  /** Receipt photos per chat per month. */
  receipts: number;
  /** Q&A requests per chat per month. */
  qaRequests: number;
  /** History retention in months. `null` = unlimited. */
  retentionMonths: number | null;
}

export interface Plan {
  id: PlanId;
  quota: PlanQuota;
}

export const PLANS: Record<PlanId, Plan> = {
  FREE: {
    id: 'FREE',
    quota: {
      transactions: 300,
      voiceMinutes: 30,
      receipts: 30,
      qaRequests: 50,
      retentionMonths: 12,
    },
  },
  PRO: {
    id: 'PRO',
    quota: {
      transactions: null, // "unlimited" — capped by the abuse ceiling below
      voiceMinutes: 300,
      receipts: 300,
      qaRequests: 500,
      retentionMonths: null,
    },
  },
};

/** Hard abuse ceiling applied even to "unlimited" PRO transactions (docs/tenancy.md §2). */
export const PRO_ABUSE_CEILING = 5000;

/**
 * Token-bucket rate limits for pipeline processing (docs/tenancy.md §3). Excess messages are silently
 * dropped from the pipeline — the chat keeps working, the bot just doesn't process the flood. `capacity`
 * is the burst size; `refillPerMin` is the sustained rate. Single source of truth — do not duplicate.
 */
export const RATE_LIMITS = {
  chat: { capacity: 20, refillPerMin: 20 },
  user: { capacity: 10, refillPerMin: 10 },
} as const;

/**
 * PRO subscription pricing in Telegram Stars (XTR). Exact number is TBD (docs/tenancy.md §4);
 * this placeholder is wired up in Phase 8 billing.
 */
export const PRO_STARS_PRICE = 150;

/** PRO subscription length in days (docs/tenancy.md §4). */
export const PRO_PERIOD_DAYS = 30;

export function getPlan(id: PlanId): Plan {
  return PLANS[id];
}
