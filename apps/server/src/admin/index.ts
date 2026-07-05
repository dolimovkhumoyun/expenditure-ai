/**
 * Admin API composition root (docs/admin-panel.md §4). Registers security plugins (helmet, CORS locked
 * to the admin origin, cookie) and the RFC 7807 error handler, then mounts every router under
 * `/admin/api/v1`. Each router is registered in its own encapsulated plugin scope so a router's
 * `requireAuth` preHandler hook applies only to that router — the auth routes (login/refresh) stay open.
 */
import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import fastifyHelmet from '@fastify/helmet';
import type { FastifyInstance } from 'fastify';
import { config } from '@budget/shared';
import { registerErrorHandler } from './problem.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { registerChatRoutes } from './routes/chats.js';
import { registerUserRoutes } from './routes/users.js';
import { registerTransactionRoutes } from './routes/transactions.js';
import { registerUsageRoutes } from './routes/usage.js';
import { registerAuditRoutes } from './routes/audit.js';
import { registerSupportRoutes } from './routes/support.js';
import type { AdminDeps } from './deps.js';

export async function registerAdminApi(app: FastifyInstance, deps: AdminDeps): Promise<void> {
  await app.register(
    async (admin) => {
      // CSP/HSTS headers belong on the SPA host (nginx); for the JSON API we keep HSTS + nosniff and
      // skip CSP (it governs HTML, which this API never serves).
      await admin.register(fastifyHelmet, { contentSecurityPolicy: false });
      await admin.register(fastifyCors, {
        origin: config.ADMIN_WEB_ORIGIN ?? true,
        credentials: true,
      });
      await admin.register(fastifyCookie);
      registerErrorHandler(admin);

      // Open routes (login/refresh attach their own per-route guards).
      await admin.register(async (s) => registerAuthRoutes(s));
      // Guarded routers — each isolates its `requireAuth` hook in its own scope.
      await admin.register(async (s) => registerDashboardRoutes(s));
      await admin.register(async (s) => registerChatRoutes(s, deps));
      await admin.register(async (s) => registerUserRoutes(s));
      await admin.register(async (s) => registerTransactionRoutes(s));
      await admin.register(async (s) => registerUsageRoutes(s));
      await admin.register(async (s) => registerAuditRoutes(s));
      await admin.register(async (s) => registerSupportRoutes(s, deps));
    },
    { prefix: '/admin/api/v1' },
  );
}
