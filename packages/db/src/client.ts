import { PrismaClient } from '@prisma/client';

/**
 * The single raw PrismaClient instance for the whole system. packages/db is the only place Prisma
 * is instantiated (Hard Rule #1).
 *
 * `baseClient` is unguarded — it must never be used directly for tenant models. Instead:
 *   - general code imports the guarded `prisma` (from ./tenancy.ts) and, for tenant models,
 *     the `forChat(chatId)` scoped repositories;
 *   - admin routes (Phase 7) use the cross-tenant `adminPrisma` exported here, kept as a named
 *     export so its privileged, tenant-crossing use is greppable.
 *
 * This module has no dependency on ./tenancy.ts, keeping the import graph one-directional
 * (tenancy → client) and free of initialization cycles.
 */
export const baseClient = new PrismaClient();

/** Cross-tenant client — admin routes only (Phase 7). Kept as a named export for auditability. */
export const adminPrisma = baseClient;

export type { PrismaClient };
