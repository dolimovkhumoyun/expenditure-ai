/**
 * Usage & costs (docs/admin-panel.md §3.5): per-chat monthly usage (sortable by cost to spot expensive
 * tenants), a token/cost breakdown per operation from the LlmUsage telemetry, and the dead-letter queue
 * viewer with retry/discard. Reads via `adminPrisma`; DLQ via BullMQ.
 */
import type { FastifyInstance } from 'fastify';
import { adminPrisma } from '@budget/db';
import {
  usageQuerySchema,
  paginationSchema,
  type UsageRow,
  type OperationBreakdownRow,
  type DlqJob,
  type Page,
} from '@budget/shared';
import { requireAuth } from '../auth/guard.js';
import { writeAudit } from '../audit.js';
import { notFound } from '../problem.js';
import { cursorArgs, slicePage, currentPeriod } from '../pagination.js';
import { decimalNum } from '../serialize.js';
import { listDlq, retryDlq, discardDlq } from '../dlq.js';

export function registerUsageRoutes(app: FastifyInstance): void {
  app.addHook('preHandler', requireAuth);

  // Per-chat monthly usage, sorted by cost (spot expensive tenants).
  app.get('/usage', async (request): Promise<Page<UsageRow>> => {
    const q = usageQuerySchema.parse(request.query);
    const period = q.period ?? currentPeriod();
    const rows = await adminPrisma.usage.findMany({
      where: { period },
      orderBy: [{ costUsd: 'desc' }, { id: 'desc' }],
      include: { chat: true },
      ...cursorArgs(q.cursor, q.limit, (s) => ({ id: Number(s) })),
    });
    const page = slicePage(rows, q.limit, (r) => String(r.id));
    const items: UsageRow[] = page.items.map((u) => ({
      chatId: u.chatId.toString(),
      chatTitle: u.chat.title,
      period: u.period,
      transactions: u.transactions,
      voiceMinutes: u.voiceMinutes,
      receipts: u.receipts,
      qaRequests: u.qaRequests,
      costUsd: decimalNum(u.costUsd),
    }));
    return { items, nextCursor: page.nextCursor };
  });

  // Token/cost breakdown per operation (classify/extract/vision/transcribe/qa) for a month.
  app.get('/usage/breakdown', async (request): Promise<OperationBreakdownRow[]> => {
    const period = usageQuerySchema.parse(request.query).period ?? currentPeriod();
    const groups = await adminPrisma.llmUsage.groupBy({
      by: ['operation', 'provider'],
      where: { period },
      _sum: { inputTokens: true, outputTokens: true, costUsd: true },
    });
    return groups.map((g) => ({
      operation: g.operation,
      provider: g.provider,
      inputTokens: g._sum.inputTokens ?? 0,
      outputTokens: g._sum.outputTokens ?? 0,
      costUsd: decimalNum(g._sum.costUsd),
    }));
  });

  // Dead-letter queue viewer.
  app.get('/usage/dlq', async (request): Promise<{ items: DlqJob[] }> => {
    const { limit } = paginationSchema.parse(request.query);
    return { items: await listDlq(limit) };
  });

  app.post('/usage/dlq/:id/retry', async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!(await retryDlq(id))) throw notFound('Job not found');
    await writeAudit(request.admin!.id, 'dlq.retry', 'job', id);
    return reply.send({ ok: true });
  });

  app.post('/usage/dlq/:id/discard', async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!(await discardDlq(id))) throw notFound('Job not found');
    await writeAudit(request.admin!.id, 'dlq.discard', 'job', id);
    return reply.send({ ok: true });
  });
}
