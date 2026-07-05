/**
 * Static spending reports for `/month` and `/week` (docs/llm-pipeline.md §6 — no LLM). Period
 * boundaries are resolved in the **chat's timezone** (not the server's), then queried through the
 * scoped repository so a report only ever sees the asking chat's rows.
 */
import { forChat } from '@budget/db';
import type { Lang } from '@budget/shared';

export interface ReportRow {
  code: string;
  /** Category display name in the chat's language. */
  name: string;
  currency: string;
  total: number;
}

export interface SpendingReport {
  /** Grand total of expenses per currency, largest first. */
  totals: { currency: string; total: number }[];
  /** Per-category expense breakdown, largest first. */
  rows: ReportRow[];
}

/** Milliseconds `date`'s wall-clock is ahead of UTC in `tz` (DST-correct for the instant given). */
function tzOffsetMs(date: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value])) as Record<string, string>;
  const asUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour),
    Number(p.minute),
    Number(p.second),
  );
  return asUtc - date.getTime();
}

/** The UTC instant of a wall-clock time (`y-m-d h:min`, 1-based month) in `tz`. */
function zonedWallToUtc(y: number, m: number, d: number, h: number, min: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d, h, min);
  return new Date(guess - tzOffsetMs(new Date(guess), tz));
}

/** Local calendar parts of `now` as seen in `tz`. */
function localParts(now: Date, tz: string): { y: number; m: number; d: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value])) as Record<string, string>;
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
}

/** [start of the current calendar month in `tz`, now]. */
export function monthRange(now: Date, tz: string): { from: Date; to: Date } {
  const { y, m } = localParts(now, tz);
  return { from: zonedWallToUtc(y, m, 1, 0, 0, tz), to: now };
}

/** [start of the current week (Monday) in `tz`, now]. */
export function weekRange(now: Date, tz: string): { from: Date; to: Date } {
  const { y, m, d } = localParts(now, tz);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  const sinceMonday = (dow + 6) % 7;
  return { from: zonedWallToUtc(y, m, d - sinceMonday, 0, 0, tz), to: now };
}

/** Aggregate a chat's confirmed expenses over [from, to] into per-currency totals + a category breakdown. */
export async function spendingReport(
  chatId: bigint,
  range: { from: Date; to: Date },
  lang: Lang,
): Promise<SpendingReport> {
  const repos = forChat(chatId);
  const [grouped, categories] = await Promise.all([
    repos.transactions.groupByCategory(range),
    repos.categories.listActive(),
  ]);

  const nameById = new Map<number, { code: string; name: string }>(
    categories.map((c) => [
      c.id,
      { code: c.code, name: lang === 'uz' ? c.nameUz : lang === 'en' ? c.nameEn : c.nameRu },
    ]),
  );

  const totals = new Map<string, number>();
  const rows: ReportRow[] = grouped.map((g) => {
    const amount = g._sum.amount ? Number(g._sum.amount) : 0;
    totals.set(g.currency, (totals.get(g.currency) ?? 0) + amount);
    const cat = nameById.get(g.categoryId);
    return {
      code: cat?.code ?? 'other',
      name: cat?.name ?? 'other',
      currency: g.currency,
      total: amount,
    };
  });

  rows.sort((a, b) => b.total - a.total);
  return {
    totals: [...totals.entries()]
      .map(([currency, total]) => ({ currency, total }))
      .sort((a, b) => b.total - a.total),
    rows,
  };
}
