/**
 * Chats: cross-tenant list/detail + operator actions (docs/admin-panel.md §3.2). Reads via `adminPrisma`;
 * every action audits and, where it affects the chat, notifies it via the bot. Suspend/activate are
 * allowed for SUPPORT; plan change + quota override are SUPERADMIN-only (RBAC composed per route).
 */
import type { FastifyInstance } from 'fastify';
import { adminPrisma, getQuotaOverride, Prisma } from '@budget/db';
import {
  PLANS,
  chatListQuerySchema,
  suspendSchema,
  quotaOverrideSchema,
  planChangeSchema,
  serviceMessageSchema,
  type ChatListItem,
  type ChatDetail,
  type Page,
  type PlanId,
} from '@budget/shared';
import { requireAuth, requireRole } from '../auth/guard.js';
import { writeAudit } from '../audit.js';
import { badRequest, notFound } from '../problem.js';
import { cursorArgs, slicePage, currentPeriod } from '../pagination.js';
import { decimalNum, decimalStr } from '../serialize.js';
import type { AdminDeps } from '../deps.js';

/** Parse a chat id path param into a BigInt, rejecting garbage with 400. */
function parseChatId(raw: string): bigint {
  if (!/^-?\d+$/.test(raw)) throw badRequest('Invalid chat id');
  return BigInt(raw);
}

export function registerChatRoutes(app: FastifyInstance, deps: AdminDeps): void {
  app.addHook('preHandler', requireAuth);

  // ── List ──────────────────────────────────────────────────────────────────
  app.get('/chats', async (request): Promise<Page<ChatListItem>> => {
    const q = chatListQuerySchema.parse(request.query);

    const where: Prisma.ChatWhereInput = {};
    if (q.status) where.status = q.status;
    if (q.plan) where.plan = q.plan;
    if (q.search) {
      const asId = /^-?\d+$/.test(q.search) ? BigInt(q.search) : null;
      where.OR = [
        { title: { contains: q.search, mode: 'insensitive' } },
        ...(asId != null ? [{ id: asId }] : []),
      ];
    }

    const orderBy: Prisma.ChatOrderByWithRelationInput[] =
      q.sort === 'activity'
        ? [{ updatedAt: 'desc' }, { id: 'desc' }]
        : [{ createdAt: 'desc' }, { id: 'desc' }];

    const chats = await adminPrisma.chat.findMany({
      where,
      orderBy,
      ...cursorArgs(q.cursor, q.limit, (s) => ({ id: BigInt(s) })),
    });
    const page = slicePage(chats, q.limit, (c) => c.id.toString());

    const ids = page.items.map((c) => c.id);
    const period = currentPeriod();
    const [memberCounts, usages] = await Promise.all([
      adminPrisma.chatMember.groupBy({
        by: ['chatId'],
        where: { chatId: { in: ids } },
        _count: { userId: true },
      }),
      adminPrisma.usage.findMany({ where: { chatId: { in: ids }, period } }),
    ]);
    const memberMap = new Map(memberCounts.map((m) => [m.chatId.toString(), m._count.userId]));
    const usageMap = new Map(usages.map((u) => [u.chatId.toString(), u]));

    let items: ChatListItem[] = page.items.map((c) => {
      const u = usageMap.get(c.id.toString());
      return {
        id: c.id.toString(),
        title: c.title,
        plan: c.plan,
        status: c.status,
        members: memberMap.get(c.id.toString()) ?? 0,
        txThisMonth: u?.transactions ?? 0,
        costThisMonthUsd: decimalNum(u?.costUsd),
        createdAt: c.createdAt.toISOString(),
      };
    });
    // "cost" sort is page-local (the Usage page does global cost ranking); createdAt/activity are DB-sorted.
    if (q.sort === 'cost') items = items.sort((a, b) => b.costThisMonthUsd - a.costThisMonthUsd);

    return { items, nextCursor: page.nextCursor };
  });

  // ── Detail ────────────────────────────────────────────────────────────────
  app.get('/chats/:id', async (request): Promise<ChatDetail> => {
    const id = parseChatId((request.params as { id: string }).id);
    const chat = await adminPrisma.chat.findUnique({
      where: { id },
      include: {
        members: { include: { user: true } },
        subscriptions: { orderBy: { startsAt: 'desc' } },
      },
    });
    if (!chat) throw notFound('Chat not found');

    const period = currentPeriod();
    const [override, usage, history] = await Promise.all([
      getQuotaOverride(id),
      adminPrisma.usage.findUnique({ where: { chatId_period: { chatId: id, period } } }),
      adminPrisma.usage.findMany({ where: { chatId: id }, orderBy: { period: 'desc' }, take: 6 }),
    ]);

    const quota = PLANS[chat.plan as PlanId].quota;
    const quotaRows = [
      { key: 'transactions', used: usage?.transactions ?? 0, limit: override?.transactions ?? quota.transactions },
      { key: 'voiceMinutes', used: usage?.voiceMinutes ?? 0, limit: override?.voiceMinutes ?? quota.voiceMinutes },
      { key: 'receipts', used: usage?.receipts ?? 0, limit: override?.receipts ?? quota.receipts },
      { key: 'qaRequests', used: usage?.qaRequests ?? 0, limit: override?.qaRequests ?? quota.qaRequests },
    ];

    return {
      id: chat.id.toString(),
      title: chat.title,
      type: chat.type,
      plan: chat.plan,
      status: chat.status,
      suspendReason: chat.suspendReason,
      language: chat.language,
      defaultCurrency: chat.defaultCurrency,
      timezone: chat.timezone,
      onboardedAt: chat.onboardedAt?.toISOString() ?? null,
      createdAt: chat.createdAt.toISOString(),
      members: chat.members.map((m) => ({
        userId: m.userId.toString(),
        firstName: m.user.firstName,
        username: m.user.username,
        role: m.role,
      })),
      quota: quotaRows,
      quotaOverride: override
        ? {
            transactions: override.transactions,
            voiceMinutes: override.voiceMinutes,
            receipts: override.receipts,
            qaRequests: override.qaRequests,
            reason: override.reason,
          }
        : null,
      usageHistory: history
        .map((h) => ({ period: h.period, transactions: h.transactions, costUsd: decimalNum(h.costUsd) }))
        .reverse(),
      subscriptions: chat.subscriptions.map((s) => ({
        id: s.id,
        plan: s.plan,
        starsAmount: s.starsAmount,
        startsAt: s.startsAt.toISOString(),
        expiresAt: s.expiresAt.toISOString(),
      })),
    };
  });

  // ── Suspend / Activate (SUPPORT allowed) ────────────────────────────────────
  app.post('/chats/:id/suspend', async (request, reply) => {
    const id = parseChatId((request.params as { id: string }).id);
    const { reason } = suspendSchema.parse(request.body);
    const before = await adminPrisma.chat.findUnique({ where: { id } });
    if (!before) throw notFound('Chat not found');

    await adminPrisma.chat.update({
      where: { id },
      data: { status: 'SUSPENDED', suspendReason: reason },
    });
    await writeAudit(request.admin!.id, 'chat.suspend', 'chat', id.toString(), {
      before: { status: before.status },
      after: { status: 'SUSPENDED', reason },
    });
    await deps.telegram
      .sendMessage(id, `⛔️ This chat has been suspended by an operator.\nReason: ${reason}`)
      .catch(() => undefined);
    return reply.send({ ok: true });
  });

  app.post('/chats/:id/activate', async (request, reply) => {
    const id = parseChatId((request.params as { id: string }).id);
    const before = await adminPrisma.chat.findUnique({ where: { id } });
    if (!before) throw notFound('Chat not found');

    await adminPrisma.chat.update({
      where: { id },
      data: { status: 'ACTIVE', suspendReason: null },
    });
    await writeAudit(request.admin!.id, 'chat.activate', 'chat', id.toString(), {
      before: { status: before.status },
    });
    await deps.telegram
      .sendMessage(id, '✅ This chat has been reactivated. Welcome back!')
      .catch(() => undefined);
    return reply.send({ ok: true });
  });

  // ── Quota override (SUPERADMIN) ──────────────────────────────────────────────
  app.post(
    '/chats/:id/quota-override',
    { preHandler: requireRole('SUPERADMIN') },
    async (request, reply) => {
      const id = parseChatId((request.params as { id: string }).id);
      const body = quotaOverrideSchema.parse(request.body);
      if (!(await adminPrisma.chat.findUnique({ where: { id } }))) throw notFound('Chat not found');

      const data = {
        transactions: body.transactions ?? null,
        voiceMinutes: body.voiceMinutes ?? null,
        receipts: body.receipts ?? null,
        qaRequests: body.qaRequests ?? null,
        reason: body.reason,
      };
      await adminPrisma.quotaOverride.upsert({
        where: { chatId: id },
        create: { chatId: id, ...data },
        update: data,
      });
      await writeAudit(request.admin!.id, 'chat.quota_override', 'chat', id.toString(), data);
      return reply.send({ ok: true });
    },
  );

  // ── Plan change / comp (SUPERADMIN) ──────────────────────────────────────────
  app.post(
    '/chats/:id/plan',
    { preHandler: requireRole('SUPERADMIN') },
    async (request, reply) => {
      const id = parseChatId((request.params as { id: string }).id);
      const { plan, reason } = planChangeSchema.parse(request.body);
      const before = await adminPrisma.chat.findUnique({ where: { id } });
      if (!before) throw notFound('Chat not found');

      await adminPrisma.chat.update({ where: { id }, data: { plan } });
      await writeAudit(request.admin!.id, 'chat.plan_change', 'chat', id.toString(), {
        before: { plan: before.plan },
        after: { plan },
        reason,
      });
      return reply.send({ ok: true });
    },
  );

  // ── Service message (SUPPORT allowed) ────────────────────────────────────────
  app.post('/chats/:id/service-message', async (request, reply) => {
    const id = parseChatId((request.params as { id: string }).id);
    const { text } = serviceMessageSchema.parse(request.body);
    if (!(await adminPrisma.chat.findUnique({ where: { id } }))) throw notFound('Chat not found');

    await deps.telegram.sendMessage(id, text);
    await writeAudit(request.admin!.id, 'chat.service_message', 'chat', id.toString(), { text });
    return reply.send({ ok: true });
  });

  // ── Export (CSV) ─────────────────────────────────────────────────────────────
  app.get('/chats/:id/export', async (request, reply) => {
    const id = parseChatId((request.params as { id: string }).id);
    if (!(await adminPrisma.chat.findUnique({ where: { id } }))) throw notFound('Chat not found');

    const txs = await adminPrisma.transaction.findMany({
      where: { chatId: id },
      orderBy: { txDate: 'desc' },
      include: { category: true, user: true },
    });
    const header = 'id,date,amount,currency,type,category,payer,merchant,source,status';
    const lines = txs.map((t) =>
      [
        t.id,
        t.txDate.toISOString().slice(0, 10),
        decimalStr(t.amount),
        t.currency,
        t.type,
        t.category.code,
        t.user.firstName.replace(/,/g, ' '),
        (t.merchant ?? '').replace(/,/g, ' '),
        t.source,
        t.status,
      ].join(','),
    );
    await writeAudit(request.admin!.id, 'chat.export', 'chat', id.toString(), { count: txs.length });
    return reply
      .type('text/csv')
      .header('content-disposition', `attachment; filename="chat-${id}-transactions.csv"`)
      .send([header, ...lines].join('\n'));
  });
}
