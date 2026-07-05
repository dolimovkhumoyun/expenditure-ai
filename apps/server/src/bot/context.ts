import type { Context } from 'grammy';
import type { Chat } from '@budget/db';

/**
 * grammY context flavor: the tenancy middleware attaches the loaded, ACTIVE chat to `ctx.tenant`
 * so downstream handlers never re-query it. Absent until the middleware runs.
 */
export interface TenantFlavor {
  tenant?: Chat;
}

export type MyContext = Context & TenantFlavor;
