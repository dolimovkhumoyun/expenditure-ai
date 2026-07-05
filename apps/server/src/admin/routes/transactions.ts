/**
 * Transactions: read-only cross-tenant browser for support/debugging (docs/admin-panel.md §3.4). No
 * editing of user financial data from the panel — corrections happen in Telegram — except a SUPERADMIN
 * soft-delete of an abusive record (audited). Reads via `adminPrisma`.
 */
import type { FastifyInstance } from 'fastify';
import { adminPrisma, Prisma } from '@budget/db';
import { txListQuerySchema, type TxListItem, type Page } from '@budget/shared';
import { requireAuth, requireRole } from '../auth/guard.js';
import { writeAudit } from '../audit.js';
import { badRequest, notFound } from '../problem.js';
import { cursorArgs, slicePage } from '../pagination.js';
import { decimalStr } from '../serialize.js';

export function registerTransactionRoutes(app: FastifyInstance): void {
  app.addHook('preHandler', requireAuth);

  app.get('/transactions', async (request): Promise<Page<TxListItem>> => {
    const q = txListQuerySchema.parse(request.query);
    const where: Prisma.TransactionWhereInput = {};
    if (q.chatId) where.chatId = BigInt(q.chatId);
    if (q.userId) where.userId = BigInt(q.userId);
    if (q.categoryId != null) where.categoryId = q.categoryId;
    if (q.status) where.status = q.status;
    if (q.source) where.source = q.source;
    if (q.from || q.to) {
      where.txDate = {
        ...(q.from ? { gte: new Date(q.from) } : {}),
        ...(q.to ? { lte: new Date(q.to) } : {}),
      };
    }
    if (q.minAmount != null || q.maxAmount != null) {
      where.amount = {
        ...(q.minAmount != null ? { gte: q.minAmount } : {}),
        ...(q.maxAmount != null ? { lte: q.maxAmount } : {}),
      };
    }

    const txs = await adminPrisma.transaction.findMany({
      where,
      orderBy: [{ txDate: 'desc' }, { id: 'desc' }],
      include: { category: true, user: true, chat: true },
      ...cursorArgs(q.cursor, q.limit, (s) => ({ id: Number(s) })),
    });
    const page = slicePage(txs, q.limit, (t) => String(t.id));

    const items: TxListItem[] = page.items.map((t) => ({
      id: t.id,
      chatId: t.chatId.toString(),
      chatTitle: t.chat.title,
      amount: decimalStr(t.amount),
      currency: t.currency,
      type: t.type,
      categoryCode: t.category.code,
      userId: t.userId.toString(),
      payerName: t.user.firstName,
      merchant: t.merchant,
      txDate: t.txDate.toISOString(),
      source: t.source,
      status: t.status,
      confidence: t.confidence,
      rawText: t.rawText,
    }));
    return { items, nextCursor: page.nextCursor };
  });

  // Soft-delete an abusive record — SUPERADMIN only, audited (docs/admin-panel.md §3.4).
  app.post(
    '/transactions/:id/delete',
    { preHandler: requireRole('SUPERADMIN') },
    async (request, reply) => {
      const raw = (request.params as { id: string }).id;
      if (!/^\d+$/.test(raw)) throw badRequest('Invalid transaction id');
      const id = Number(raw);
      const tx = await adminPrisma.transaction.findUnique({ where: { id } });
      if (!tx) throw notFound('Transaction not found');

      await adminPrisma.transaction.update({ where: { id }, data: { status: 'DELETED' } });
      await writeAudit(request.admin!.id, 'transaction.delete', 'transaction', String(id), {
        chatId: tx.chatId.toString(),
        before: { status: tx.status },
      });
      return reply.send({ ok: true });
    },
  );
}
