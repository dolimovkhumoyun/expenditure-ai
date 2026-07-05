/**
 * Dashboard KPIs + spend-by-provider chart (docs/admin-panel.md §3.1). All reads are cross-tenant via
 * `adminPrisma`. Today's LLM spend comes from the Redis daily-budget counter (the same one the circuit
 * breaker reads); the month figure and the provider split come from the LlmUsage telemetry table.
 */
import type { FastifyInstance } from 'fastify';
import { adminPrisma } from '@budget/db';
import { config, getDailySpend, type DashboardKpis, type ProviderSpendPoint } from '@budget/shared';
import { requireAuth } from '../auth/guard.js';
import { queueDepth, dlqCount } from '../dlq.js';
import { currentPeriod } from '../pagination.js';
import { decimalNum } from '../serialize.js';

const startOfTodayUtc = (): Date => new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
const daysAgo = (n: number): Date => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

export function registerDashboardRoutes(app: FastifyInstance): void {
  app.addHook('preHandler', requireAuth);

  app.get('/dashboard', async (): Promise<DashboardKpis> => {
    const today = startOfTodayUtc();
    const [
      active,
      suspended,
      total,
      new7,
      new30,
      transactionsToday,
      dauGroups,
      monthAgg,
      spendTodayUsd,
      depth,
      dead,
    ] = await Promise.all([
      adminPrisma.chat.count({ where: { status: 'ACTIVE' } }),
      adminPrisma.chat.count({ where: { status: 'SUSPENDED' } }),
      adminPrisma.chat.count(),
      adminPrisma.chat.count({ where: { createdAt: { gte: daysAgo(7) } } }),
      adminPrisma.chat.count({ where: { createdAt: { gte: daysAgo(30) } } }),
      adminPrisma.transaction.count({
        where: { createdAt: { gte: today }, status: { not: 'DELETED' } },
      }),
      adminPrisma.transaction.groupBy({ by: ['chatId'], where: { createdAt: { gte: today } } }),
      adminPrisma.usage.aggregate({
        _sum: { costUsd: true },
        where: { period: currentPeriod() },
      }),
      getDailySpend(),
      queueDepth(),
      dlqCount(),
    ]);

    return {
      chats: { active, suspended, total },
      newChats: { last7d: new7, last30d: new30 },
      transactionsToday,
      dauChats: dauGroups.length,
      spend: {
        todayUsd: spendTodayUsd,
        monthUsd: decimalNum(monthAgg._sum.costUsd),
        dailyBudgetUsd: config.GLOBAL_DAILY_BUDGET_USD,
      },
      queue: { depth, deadLetter: dead },
    };
  });

  app.get('/dashboard/spend-by-provider', async (): Promise<ProviderSpendPoint[]> => {
    // Bucket the last 30 days of LlmUsage by day + provider in the DB, then pivot to one row per day.
    const rows = await adminPrisma.$queryRaw<{ date: string; provider: string; cost: number }[]>`
      SELECT to_char("createdAt", 'YYYY-MM-DD') AS date, provider, SUM("costUsd")::float8 AS cost
      FROM "LlmUsage"
      WHERE "createdAt" >= ${daysAgo(30)}
      GROUP BY date, provider
      ORDER BY date ASC
    `;
    const byDate = new Map<string, ProviderSpendPoint>();
    for (const r of rows) {
      const point = byDate.get(r.date) ?? { date: r.date, deepseek: 0, gemini: 0, whisper: 0 };
      if (r.provider === 'deepseek') point.deepseek += Number(r.cost);
      else if (r.provider === 'gemini') point.gemini += Number(r.cost);
      else if (r.provider === 'whisper') point.whisper += Number(r.cost);
      byDate.set(r.date, point);
    }
    return [...byDate.values()];
  });
}
