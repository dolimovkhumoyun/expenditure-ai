/**
 * Append-only audit trail (Hard Rule #9, docs/admin-panel.md §2). Every admin mutation calls
 * `writeAudit(...)` with who/what/target and a before/after payload. There is no update/delete path —
 * the AuditLog table is immutable by convention (no route exposes mutation of it).
 */
import { adminPrisma, Prisma } from '@budget/db';

export async function writeAudit(
  adminUserId: number,
  action: string,
  targetType: string,
  targetId: string,
  payload?: unknown,
): Promise<void> {
  await adminPrisma.auditLog.create({
    data: {
      adminUserId,
      action,
      targetType,
      targetId,
      payload: payload === undefined ? undefined : (payload as Prisma.InputJsonValue),
    },
  });
}
