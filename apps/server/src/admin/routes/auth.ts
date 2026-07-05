/**
 * Auth routes (docs/admin-panel.md §2, docs/security.md §3): password + TOTP login with brute-force
 * lockout, refresh-token rotation with reuse detection, logout, and `/me`. The refresh token rides in an
 * httpOnly cookie; the access token is returned in the body for the SPA to hold in memory.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { adminPrisma } from '@budget/db';
import { config, loginSchema, verifyTotp, type LoginResponse } from '@budget/shared';
import { verifyPassword } from '../auth/password.js';
import { signAccessToken, accessTtlSeconds } from '../auth/jwt.js';
import { issueSession, rotateSession, revokeByToken } from '../auth/session.js';
import { isLockedOut, recordFailure, clearFailures } from '../auth/lockout.js';
import { requireAuth } from '../auth/guard.js';
import { unauthorized, tooManyRequests } from '../problem.js';

const REFRESH_COOKIE = 'admin_refresh';

function setRefreshCookie(reply: FastifyReply, token: string): void {
  reply.setCookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: config.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/admin/api/v1/auth',
    maxAge: config.ADMIN_REFRESH_TTL_DAYS * 24 * 60 * 60,
  });
}

function clearRefreshCookie(reply: FastifyReply): void {
  reply.clearCookie(REFRESH_COOKIE, { path: '/admin/api/v1/auth' });
}

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post('/auth/login', async (request, reply) => {
    const { email, password, totp } = loginSchema.parse(request.body);

    if (await isLockedOut(email)) throw tooManyRequests('Too many failed attempts — try later');

    // One generic failure for every wrong-credential case — never reveal which factor failed.
    const fail = async (): Promise<never> => {
      await recordFailure(email);
      throw unauthorized('Invalid credentials');
    };

    const admin = await adminPrisma.adminUser.findUnique({ where: { email } });
    if (!admin || !admin.isActive) return fail();
    if (!(await verifyPassword(admin.passwordHash, password))) return fail();
    if (!admin.totpSecret || !verifyTotp(admin.totpSecret, totp)) return fail();

    await clearFailures(email);
    await adminPrisma.adminUser.update({
      where: { id: admin.id },
      data: { lastLoginAt: new Date() },
    });

    const { refreshToken } = await issueSession(admin.id);
    setRefreshCookie(reply, refreshToken);

    const body: LoginResponse = {
      accessToken: signAccessToken({ sub: admin.id, email: admin.email, role: admin.role }),
      expiresIn: accessTtlSeconds(),
      admin: { id: admin.id, email: admin.email, role: admin.role },
    };
    return reply.send(body);
  });

  app.post('/auth/refresh', async (request, reply) => {
    const token = request.cookies[REFRESH_COOKIE];
    if (!token) throw unauthorized('No refresh token');

    const result = await rotateSession(token);
    if (!result) {
      clearRefreshCookie(reply);
      throw unauthorized('Invalid refresh token');
    }
    setRefreshCookie(reply, result.session.refreshToken);

    const body: LoginResponse = {
      accessToken: signAccessToken({
        sub: result.admin.id,
        email: result.admin.email,
        role: result.admin.role,
      }),
      expiresIn: accessTtlSeconds(),
      admin: { id: result.admin.id, email: result.admin.email, role: result.admin.role },
    };
    return reply.send(body);
  });

  app.post('/auth/logout', { preHandler: requireAuth }, async (request, reply) => {
    const token = request.cookies[REFRESH_COOKIE];
    if (token) await revokeByToken(token);
    clearRefreshCookie(reply);
    return reply.send({ ok: true });
  });

  app.get('/auth/me', { preHandler: requireAuth }, async (request) => request.admin);
}
