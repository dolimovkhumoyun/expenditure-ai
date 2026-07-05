/**
 * Users: cross-tenant directory + global ban/unban (docs/admin-panel.md §3.3). The ban flag lives on
 * `User.isBanned`; setting it is audited. Reads via `adminPrisma`.
 */
import type { FastifyInstance } from 'fastify';
import { adminPrisma, Prisma } from '@budget/db';
import {
  userListQuerySchema,
  banSchema,
  type UserListItem,
  type UserDetail,
  type Page,
} from '@budget/shared';
import { requireAuth } from '../auth/guard.js';
import { writeAudit } from '../audit.js';
import { badRequest, notFound } from '../problem.js';
import { cursorArgs, slicePage } from '../pagination.js';

function parseUserId(raw: string): bigint {
  if (!/^\d+$/.test(raw)) throw badRequest('Invalid user id');
  return BigInt(raw);
}

export function registerUserRoutes(app: FastifyInstance): void {
  app.addHook('preHandler', requireAuth);

  app.get('/users', async (request): Promise<Page<UserListItem>> => {
    const q = userListQuerySchema.parse(request.query);
    const where: Prisma.UserWhereInput = {};
    if (q.search) {
      const asId = /^\d+$/.test(q.search) ? BigInt(q.search) : null;
      where.OR = [
        { username: { contains: q.search, mode: 'insensitive' } },
        { firstName: { contains: q.search, mode: 'insensitive' } },
        ...(asId != null ? [{ id: asId }] : []),
      ];
    }
    const users = await adminPrisma.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...cursorArgs(q.cursor, q.limit, (s) => ({ id: BigInt(s) })),
    });
    const page = slicePage(users, q.limit, (u) => u.id.toString());

    const ids = page.items.map((u) => u.id);
    const [memberCounts, txCounts] = await Promise.all([
      adminPrisma.chatMember.groupBy({
        by: ['userId'],
        where: { userId: { in: ids } },
        _count: { chatId: true },
      }),
      adminPrisma.transaction.groupBy({
        by: ['userId'],
        where: { userId: { in: ids } },
        _count: { id: true },
      }),
    ]);
    const memberMap = new Map(memberCounts.map((m) => [m.userId.toString(), m._count.chatId]));
    const txMap = new Map(txCounts.map((t) => [t.userId.toString(), t._count.id]));

    const items: UserListItem[] = page.items.map((u) => ({
      id: u.id.toString(),
      firstName: u.firstName,
      username: u.username,
      isBanned: u.isBanned,
      chatsCount: memberMap.get(u.id.toString()) ?? 0,
      txCount: txMap.get(u.id.toString()) ?? 0,
      createdAt: u.createdAt.toISOString(),
    }));
    return { items, nextCursor: page.nextCursor };
  });

  app.get('/users/:id', async (request): Promise<UserDetail> => {
    const id = parseUserId((request.params as { id: string }).id);
    const user = await adminPrisma.user.findUnique({
      where: { id },
      include: { memberships: { include: { chat: true } }, _count: { select: { transactions: true } } },
    });
    if (!user) throw notFound('User not found');

    return {
      id: user.id.toString(),
      firstName: user.firstName,
      username: user.username,
      isBanned: user.isBanned,
      chatsCount: user.memberships.length,
      txCount: user._count.transactions,
      createdAt: user.createdAt.toISOString(),
      memberships: user.memberships.map((m) => ({
        chatId: m.chatId.toString(),
        chatTitle: m.chat.title,
        role: m.role,
      })),
    };
  });

  app.post('/users/:id/ban', async (request, reply) => {
    const id = parseUserId((request.params as { id: string }).id);
    const { reason } = banSchema.parse(request.body);
    if (!(await adminPrisma.user.findUnique({ where: { id } }))) throw notFound('User not found');
    await adminPrisma.user.update({ where: { id }, data: { isBanned: true } });
    await writeAudit(request.admin!.id, 'user.ban', 'user', id.toString(), { reason });
    return reply.send({ ok: true });
  });

  app.post('/users/:id/unban', async (request, reply) => {
    const id = parseUserId((request.params as { id: string }).id);
    const { reason } = banSchema.parse(request.body);
    if (!(await adminPrisma.user.findUnique({ where: { id } }))) throw notFound('User not found');
    await adminPrisma.user.update({ where: { id }, data: { isBanned: false } });
    await writeAudit(request.admin!.id, 'user.unban', 'user', id.toString(), { reason });
    return reply.send({ ok: true });
  });
}
