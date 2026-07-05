/**
 * Support inbox (docs/admin-panel.md §5): list `/support` tickets and reply. A reply is delivered by the
 * bot into the chat as "Support: …" and flips the ticket to REPLIED (audited). Reads via `adminPrisma`.
 */
import type { FastifyInstance } from 'fastify';
import { adminPrisma, Prisma } from '@budget/db';
import {
  supportListQuerySchema,
  supportReplySchema,
  type SupportTicketRow,
  type Page,
} from '@budget/shared';
import { requireAuth } from '../auth/guard.js';
import { writeAudit } from '../audit.js';
import { badRequest, notFound } from '../problem.js';
import { cursorArgs, slicePage } from '../pagination.js';
import type { AdminDeps } from '../deps.js';

export function registerSupportRoutes(app: FastifyInstance, deps: AdminDeps): void {
  app.addHook('preHandler', requireAuth);

  app.get('/support', async (request): Promise<Page<SupportTicketRow>> => {
    const q = supportListQuerySchema.parse(request.query);
    const where: Prisma.SupportTicketWhereInput = {};
    if (q.status) where.status = q.status;

    const rows = await adminPrisma.supportTicket.findMany({
      where,
      orderBy: { id: 'desc' },
      ...cursorArgs(q.cursor, q.limit, (s) => ({ id: Number(s) })),
    });
    const page = slicePage(rows, q.limit, (r) => String(r.id));

    // SupportTicket has no Chat relation (chatId is a plain column) — resolve titles in one query.
    const chatIds = [...new Set(page.items.map((r) => r.chatId))];
    const chats = await adminPrisma.chat.findMany({
      where: { id: { in: chatIds } },
      select: { id: true, title: true },
    });
    const titleMap = new Map(chats.map((c) => [c.id.toString(), c.title]));

    const items: SupportTicketRow[] = page.items.map((r) => ({
      id: r.id,
      chatId: r.chatId.toString(),
      chatTitle: titleMap.get(r.chatId.toString()) ?? '(unknown)',
      userId: r.userId.toString(),
      text: r.text,
      status: r.status,
      reply: r.reply,
      createdAt: r.createdAt.toISOString(),
    }));
    return { items, nextCursor: page.nextCursor };
  });

  app.post('/support/:id/reply', async (request, reply) => {
    const raw = (request.params as { id: string }).id;
    if (!/^\d+$/.test(raw)) throw badRequest('Invalid ticket id');
    const id = Number(raw);
    const { text } = supportReplySchema.parse(request.body);

    const ticket = await adminPrisma.supportTicket.findUnique({ where: { id } });
    if (!ticket) throw notFound('Ticket not found');

    await deps.telegram.sendMessage(ticket.chatId, `💬 Support: ${text}`);
    await adminPrisma.supportTicket.update({
      where: { id },
      data: { status: 'REPLIED', reply: text, repliedBy: request.admin!.id },
    });
    await writeAudit(request.admin!.id, 'support.reply', 'ticket', String(id), {
      chatId: ticket.chatId.toString(),
    });
    return reply.send({ ok: true });
  });
}
