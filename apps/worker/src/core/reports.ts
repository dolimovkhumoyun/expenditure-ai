/**
 * Q&A report tools (docs/llm-pipeline.md §6). Whitelisted, read-only, chat-scoped functions the Q&A
 * tool-calling loop may invoke — the LLM never writes SQL (Hard Rule #3). `chatId` is injected by the
 * runtime here, never taken from LLM output; the `switch` is the whitelist, and every tool query goes
 * through `forChat` so a call can only ever see the asking chat's rows. DB access lives here only —
 * `llm/` and the processor never touch Prisma directly.
 */
import { z } from 'zod';
import { forChat } from '@budget/db';

/** A date window from the model, both bounds ISO. `to` is treated as inclusive. */
const RangeArgs = z.object({ from: z.string(), to: z.string() });
const TotalArgs = RangeArgs.extend({
  category: z.string().optional(),
  /** A numeric Telegram user id. The model sometimes fills a display name here — ignored unless numeric. */
  userId: z.string().optional(),
  currency: z.string().optional(),
});

/** Numeric Telegram user id, or undefined if the model passed something else (e.g. a name). */
function toUserId(raw: string | undefined): bigint | undefined {
  return raw && /^-?\d+$/.test(raw) ? BigInt(raw) : undefined;
}
const RecentArgs = z.object({ limit: z.coerce.number().int().positive().max(50).default(10) });

/** Parse the model's ISO bounds; returns null if either is unusable so the caller can report an error. */
function parseRange(from: string, to: string): { from: Date; to: Date } | null {
  const f = new Date(from);
  const t = new Date(to);
  if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) return null;
  return { from: f, to: t };
}

function amount(sum: { amount: unknown } | null | undefined): number {
  const a = sum?.amount;
  return a != null ? Number(a) : 0;
}

/** Lenient JSON parse of the model's tool arguments. */
function parseArgs(json: string): Record<string, unknown> {
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Execute one whitelisted tool and return a compact JSON string for the model to read. Unknown tools,
 * bad args, or an unparseable date range return an `{ error }` object instead of throwing — the model
 * sees it and can adjust or answer without the data.
 */
export async function executeQaTool(
  chatId: bigint,
  name: string,
  argsJson: string,
): Promise<string> {
  const args = parseArgs(argsJson);
  const repos = forChat(chatId);

  switch (name) {
    case 'getTotal': {
      const p = TotalArgs.safeParse(args);
      if (!p.success) return JSON.stringify({ error: 'invalid arguments' });
      const range = parseRange(p.data.from, p.data.to);
      if (!range) return JSON.stringify({ error: 'invalid date range' });
      const categoryId = p.data.category
        ? (await repos.categories.findByCode(p.data.category))?.id
        : undefined;
      const userId = toUserId(p.data.userId);
      const grouped = await repos.transactions.totalByCurrency(range, {
        ...(categoryId != null ? { categoryId } : {}),
        ...(userId != null ? { userId } : {}),
        ...(p.data.currency ? { currency: p.data.currency } : {}),
      });
      return JSON.stringify({
        totals: grouped.map((g) => ({ currency: g.currency, total: amount(g._sum) })),
      });
    }

    case 'getBreakdownByCategory': {
      const p = RangeArgs.safeParse(args);
      if (!p.success) return JSON.stringify({ error: 'invalid arguments' });
      const range = parseRange(p.data.from, p.data.to);
      if (!range) return JSON.stringify({ error: 'invalid date range' });
      const [grouped, categories] = await Promise.all([
        repos.transactions.groupByCategory(range),
        repos.categories.listActive(),
      ]);
      const codeById = new Map(categories.map((c) => [c.id, c.code]));
      const rows = grouped
        .map((g) => ({
          category: codeById.get(g.categoryId) ?? 'other',
          currency: g.currency,
          total: amount(g._sum),
        }))
        .sort((a, b) => b.total - a.total);
      return JSON.stringify({ rows });
    }

    case 'getBreakdownByUser': {
      const p = RangeArgs.safeParse(args);
      if (!p.success) return JSON.stringify({ error: 'invalid arguments' });
      const range = parseRange(p.data.from, p.data.to);
      if (!range) return JSON.stringify({ error: 'invalid date range' });
      const grouped = await repos.transactions.groupByUser(range);
      const rows = grouped
        .map((g) => ({
          userId: String(g.userId),
          currency: g.currency,
          total: amount(g._sum),
        }))
        .sort((a, b) => b.total - a.total);
      return JSON.stringify({ rows });
    }

    case 'getRecentTransactions': {
      const p = RecentArgs.safeParse(args);
      const limit = p.success ? p.data.limit : 10;
      const rows = await repos.transactions.listRecent(limit);
      return JSON.stringify({
        transactions: rows.map((t) => ({
          date: t.txDate.toISOString().slice(0, 10),
          amount: Number(t.amount),
          currency: t.currency,
          type: t.type,
          category: t.category.code,
          merchant: t.merchant,
        })),
      });
    }

    default:
      return JSON.stringify({ error: `unknown tool: ${name}` });
  }
}
