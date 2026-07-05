/**
 * Cursor pagination helpers (docs/admin-panel.md §4). The stable, unique `id` column is always the
 * cursor; list queries fetch `limit + 1` rows to detect whether another page exists. Callers order by
 * their sort field with `id` as the final tiebreaker so the cursor stays correct.
 */
import type { Page } from '@budget/shared';

/**
 * Build Prisma `take`/`skip`/`cursor` args. `makeCursor` converts the opaque cursor string into the
 * model's `WhereUniqueInput` shape (e.g. `(s) => ({ id: Number(s) })`), so the result types cleanly
 * against Prisma's `findMany` without casts.
 */
export function cursorArgs<C>(
  cursor: string | undefined,
  limit: number,
  makeCursor: (s: string) => C,
): { take: number; skip?: number; cursor?: C } {
  const args: { take: number; skip?: number; cursor?: C } = { take: limit + 1 };
  if (cursor) {
    args.skip = 1;
    args.cursor = makeCursor(cursor);
  }
  return args;
}

/** Trim the `limit + 1` fetch down to a page and compute the next cursor (null ⇒ last page). */
export function slicePage<T>(rows: T[], limit: number, cursorOf: (row: T) => string): Page<T> {
  if (rows.length <= limit) return { items: rows, nextCursor: null };
  const items = rows.slice(0, limit);
  return { items, nextCursor: cursorOf(items[items.length - 1]!) };
}

/** Current month key ("2026-07") for usage lookups. */
export const currentPeriod = (): string => new Date().toISOString().slice(0, 10).slice(0, 7);
