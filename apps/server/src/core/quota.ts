/**
 * Quota + global-budget admission (docs/tenancy.md §2–3). Runs in the webhook path **before enqueue**
 * so over-quota traffic never costs LLM tokens (Hard Rule #5). Business logic only — no Telegram: the
 * caller decides how to react (notice vs. silent). The effective limit for a metric is the admin
 * `QuotaOverride` if set, else the plan default; "unlimited" PRO transactions are still capped by the
 * abuse ceiling. Non-essential work (voice/receipts/Q&A) is additionally gated by the global daily
 * budget breaker; text logging is essential and never budget-gated.
 */
import { getQuotaOverride, forChat, type Chat, type QuotaOverride } from '@budget/db';
import { config, getDailySpend, PLANS, PRO_ABUSE_CEILING, type PlanId } from '@budget/shared';

export type QuotaMetric = 'transactions' | 'voiceMinutes' | 'receipts' | 'qaRequests';

/** Metrics whose LLM/Whisper/Gemini cost is paused when the global daily budget is exhausted (§3). */
const NON_ESSENTIAL: ReadonlySet<QuotaMetric> = new Set(['voiceMinutes', 'receipts', 'qaRequests']);

/** Monthly usage bucket key ("2026-07") — mirrors the worker's `periodKey`. */
function periodKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** Effective monthly limit for a metric: override → plan default → abuse ceiling for "unlimited". */
export function resolveLimit(
  plan: PlanId,
  override: QuotaOverride | null,
  metric: QuotaMetric,
): number {
  const o = override?.[metric];
  if (o != null) return Number(o);
  const planLimit = PLANS[plan].quota[metric];
  return planLimit ?? PRO_ABUSE_CEILING; // null ⇒ "unlimited" transactions, still abuse-capped.
}

/** True if consuming `increment` of `metric` would stay within the chat's effective monthly limit. */
export async function checkQuota(
  chat: Chat,
  metric: QuotaMetric,
  increment = 1,
  now: Date = new Date(),
): Promise<boolean> {
  const [override, usage] = await Promise.all([
    getQuotaOverride(chat.id),
    forChat(chat.id).usage.findForPeriod(periodKey(now)),
  ]);
  const limit = resolveLimit(chat.plan, override, metric);
  const used = usage ? Number(usage[metric]) : 0;
  return used + increment <= limit;
}

export type AdmitResult = { allowed: true } | { allowed: false; reason: 'quota' | 'budget' };

/**
 * Admit (or reject) a message about to consume `metric`. Rejects with `budget` when a non-essential
 * metric is blocked by the global daily budget breaker, or `quota` when the chat's monthly limit is hit.
 */
export async function admit(chat: Chat, metric: QuotaMetric, increment = 1): Promise<AdmitResult> {
  if (NON_ESSENTIAL.has(metric)) {
    const spend = await getDailySpend();
    if (spend >= config.GLOBAL_DAILY_BUDGET_USD) return { allowed: false, reason: 'budget' };
  }
  const ok = await checkQuota(chat, metric, increment);
  return ok ? { allowed: true } : { allowed: false, reason: 'quota' };
}
