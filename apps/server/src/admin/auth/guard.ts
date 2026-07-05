/**
 * Route guards (docs/security.md §3). `requireAuth` verifies the Bearer access token and attaches the
 * admin identity to the request; `requireRole` enforces RBAC on top of it. Both are Fastify preHandlers.
 * SUPPORT can read everything + suspend/activate + reply to tickets; SUPERADMIN-only actions (plan
 * change, quota override, tx soft-delete) compose `requireRole('SUPERADMIN')`.
 */
import type { preHandlerHookHandler } from 'fastify';
import type { AdminRoleName } from '@budget/shared';
import { verifyAccessToken } from './jwt.js';
import { unauthorized, forbidden } from '../problem.js';

declare module 'fastify' {
  interface FastifyRequest {
    admin?: { id: number; email: string; role: AdminRoleName };
  }
}

export const requireAuth: preHandlerHookHandler = async (request) => {
  const header = request.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
  const claims = token ? verifyAccessToken(token) : null;
  if (!claims) throw unauthorized('Missing or invalid access token');
  request.admin = { id: claims.sub, email: claims.email, role: claims.role };
};

/** RBAC preHandler — must run after `requireAuth`. */
export function requireRole(role: AdminRoleName): preHandlerHookHandler {
  return async (request) => {
    if (!request.admin) throw unauthorized();
    if (request.admin.role !== role) throw forbidden(`Requires ${role} role`);
  };
}
