/**
 * Audit log viewer (docs/admin-panel.md §3.8): a filterable, immutable table of every admin action.
 * Read-only — there is no mutation route for AuditLog. Reads via `adminPrisma`.
 */
import type { FastifyInstance } from 'fastify';
import { adminPrisma, Prisma } from '@budget/db';
import { auditQuerySchema, type AuditRow, type Page } from '@budget/shared';
import { requireAuth } from '../auth/guard.js';
import { cursorArgs, slicePage } from '../pagination.js';

export function registerAuditRoutes(app: FastifyInstance): void {
  app.addHook('preHandler', requireAuth);

  app.get('/audit', async (request): Promise<Page<AuditRow>> => {
    const q = auditQuerySchema.parse(request.query);
    const where: Prisma.AuditLogWhereInput = {};
    if (q.action) where.action = q.action;
    if (q.targetType) where.targetType = q.targetType;
    if (q.targetId) where.targetId = q.targetId;
    if (q.adminUserId != null) where.adminUserId = q.adminUserId;

    const rows = await adminPrisma.auditLog.findMany({
      where,
      orderBy: { id: 'desc' },
      include: { adminUser: true },
      ...cursorArgs(q.cursor, q.limit, (s) => ({ id: Number(s) })),
    });
    const page = slicePage(rows, q.limit, (r) => String(r.id));
    const items: AuditRow[] = page.items.map((r) => ({
      id: r.id,
      adminEmail: r.adminUser.email,
      action: r.action,
      targetType: r.targetType,
      targetId: r.targetId,
      payload: r.payload,
      createdAt: r.createdAt.toISOString(),
    }));
    return { items, nextCursor: page.nextCursor };
  });
}
