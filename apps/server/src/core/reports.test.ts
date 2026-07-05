import { describe, it, expect, vi } from 'vitest';

/**
 * `/month` `/week` reports: period boundaries resolved in the chat's timezone (not the server's) and
 * per-currency + per-category aggregation. `@budget/db` is mocked so no Postgres is needed.
 */
const groupRows: unknown[] = [];
const categoryRows: unknown[] = [];

vi.mock('@budget/db', () => ({
  forChat: () => ({
    transactions: { groupByCategory: async () => groupRows },
    categories: { listActive: async () => categoryRows },
  }),
}));

const { monthRange, weekRange, spendingReport } = await import('./reports.js');

/** Format an instant's wall clock in a timezone for assertions. */
function inTz(date: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'long',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  ) as Record<string, string>;
  return { weekday: p.weekday, day: p.day, hour: p.hour, minute: p.minute };
}

const NOW = new Date('2026-07-05T10:00:00Z'); // a Sunday; 15:00 in Tashkent (UTC+5)
const TZ = 'Asia/Tashkent';

describe('period ranges (chat timezone)', () => {
  it('monthRange starts at 00:00 on the 1st of the local month', () => {
    const { from, to } = monthRange(NOW, TZ);
    const f = inTz(from, TZ);
    expect(f.day).toBe('01');
    expect(`${f.hour}:${f.minute}`).toBe('00:00');
    expect(to).toBe(NOW);
    // Tashkent is UTC+5 with no DST → 2026-07-01 00:00 local = 2026-06-30 19:00 UTC.
    expect(from.toISOString()).toBe('2026-06-30T19:00:00.000Z');
  });

  it('weekRange starts at 00:00 on the local Monday', () => {
    const { from, to } = weekRange(NOW, TZ);
    const f = inTz(from, TZ);
    expect(f.weekday).toBe('Monday');
    expect(`${f.hour}:${f.minute}`).toBe('00:00');
    expect(to).toBe(NOW);
  });
});

describe('spendingReport', () => {
  it('aggregates per-currency totals and a localized category breakdown, largest first', async () => {
    groupRows.length = 0;
    categoryRows.length = 0;
    groupRows.push(
      { categoryId: 1, currency: 'UZS', _sum: { amount: 30000 } },
      { categoryId: 2, currency: 'UZS', _sum: { amount: 10000 } },
      { categoryId: 1, currency: 'USD', _sum: { amount: 20 } },
    );
    categoryRows.push(
      { id: 1, code: 'food', nameUz: 'Oziq', nameRu: 'Еда', nameEn: 'Food' },
      { id: 2, code: 'transport', nameUz: 'Trans', nameRu: 'Транспорт', nameEn: 'Transport' },
    );

    const report = await spendingReport(123n, monthRange(NOW, TZ), 'ru');

    expect(report.totals).toEqual([
      { currency: 'UZS', total: 40000 },
      { currency: 'USD', total: 20 },
    ]);
    expect(report.rows[0]).toEqual({ code: 'food', name: 'Еда', currency: 'UZS', total: 30000 });
    expect(report.rows.map((r) => r.total)).toEqual([30000, 10000, 20]); // sorted desc
    expect(report.rows.find((r) => r.code === 'transport')!.name).toBe('Транспорт');
  });

  it('returns empty totals/rows when there is nothing', async () => {
    groupRows.length = 0;
    categoryRows.length = 0;
    const report = await spendingReport(123n, weekRange(NOW, TZ), 'en');
    expect(report.totals).toEqual([]);
    expect(report.rows).toEqual([]);
  });
});
