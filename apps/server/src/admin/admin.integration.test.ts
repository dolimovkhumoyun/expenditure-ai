import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { adminPrisma, AdminRole } from '@budget/db';
import { currentTotp, setRateLimitRedis, config } from '@budget/shared';
import { registerAdminApi } from './index.js';
import { hashPassword } from './auth/password.js';
import type { AdminTelegram } from './deps.js';

/**
 * Admin API authz + auth-flow suite (docs/testing.md §4). DB-backed via `adminPrisma`; auto-skips when
 * no Postgres is reachable. Covers the RBAC matrix (SUPPORT vs SUPERADMIN per mutating route), login
 * lockout, refresh rotation + reuse detection, and the audit-row-per-mutation guarantee (Rule #9).
 */
const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const PASSWORD = 'password1234';
const SUPER_EMAIL = 'super@admintest.local';
const SUPPORT_EMAIL = 'support@admintest.local';
const CHAT_ID = -9100000000001n;

async function reachable(): Promise<boolean> {
  try {
    await adminPrisma.adminUser.count();
    return true;
  } catch {
    return false;
  }
}

/** In-memory Redis just for the lockout counter (incr/get/del/expire). */
function memoryRedis() {
  const store = new Map<string, string>();
  return {
    incr: async (k: string) => {
      const v = Number(store.get(k) ?? '0') + 1;
      store.set(k, String(v));
      return v;
    },
    expire: async () => 1,
    get: async (k: string) => store.get(k) ?? null,
    del: async (k: string) => (store.delete(k) ? 1 : 0),
  } as unknown as Parameters<typeof setRateLimitRedis>[0];
}

const sentMessages: { chatId: bigint; text: string }[] = [];
const fakeTelegram: AdminTelegram = {
  sendMessage: async (chatId, text) => {
    sentMessages.push({ chatId, text });
  },
};

async function cleanup(): Promise<void> {
  const admins = await adminPrisma.adminUser.findMany({
    where: { email: { in: [SUPER_EMAIL, SUPPORT_EMAIL] } },
    select: { id: true },
  });
  const ids = admins.map((a) => a.id);
  await adminPrisma.auditLog.deleteMany({ where: { adminUserId: { in: ids } } });
  await adminPrisma.adminSession.deleteMany({ where: { adminUserId: { in: ids } } });
  await adminPrisma.adminUser.deleteMany({ where: { email: { in: [SUPER_EMAIL, SUPPORT_EMAIL] } } });
  await adminPrisma.quotaOverride.deleteMany({ where: { chatId: CHAT_ID } });
  await adminPrisma.chat.deleteMany({ where: { id: CHAT_ID } });
}

const dbReachable = await reachable();

describe.skipIf(!dbReachable)('admin API', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await cleanup();
    const passwordHash = await hashPassword(PASSWORD);
    await adminPrisma.adminUser.create({
      data: { email: SUPER_EMAIL, passwordHash, role: AdminRole.SUPERADMIN, totpSecret: TOTP_SECRET },
    });
    await adminPrisma.adminUser.create({
      data: { email: SUPPORT_EMAIL, passwordHash, role: AdminRole.SUPPORT, totpSecret: TOTP_SECRET },
    });
    await adminPrisma.chat.create({
      data: { id: CHAT_ID, title: 'Authz Test Chat', type: 'supergroup', onboardedAt: new Date() },
    });

    app = Fastify();
    await registerAdminApi(app as unknown as FastifyInstance, { telegram: fakeTelegram });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await cleanup();
    setRateLimitRedis(undefined);
  });

  beforeEach(() => {
    setRateLimitRedis(undefined);
    sentMessages.length = 0;
  });

  async function login(email: string): Promise<{ token: string; refreshCookie: string }> {
    const res = await app.inject({
      method: 'POST',
      url: '/admin/api/v1/auth/login',
      payload: { email, password: PASSWORD, totp: currentTotp(TOTP_SECRET) },
    });
    expect(res.statusCode).toBe(200);
    const refresh = res.cookies.find((c) => c.name === 'admin_refresh');
    return { token: res.json().accessToken as string, refreshCookie: `admin_refresh=${refresh!.value}` };
  }

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  it('logs in with password + TOTP and rejects a bad code', async () => {
    const { token } = await login(SUPER_EMAIL);
    expect(token).toBeTruthy();

    const bad = await app.inject({
      method: 'POST',
      url: '/admin/api/v1/auth/login',
      payload: { email: SUPER_EMAIL, password: PASSWORD, totp: '000000' },
    });
    expect(bad.statusCode).toBe(401);
  });

  it('requires a valid access token on guarded routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/admin/api/v1/dashboard' });
    expect(res.statusCode).toBe(401);
  });

  it('enforces the RBAC matrix (SUPPORT vs SUPERADMIN)', async () => {
    const support = (await login(SUPPORT_EMAIL)).token;
    const superadmin = (await login(SUPER_EMAIL)).token;
    const base = `/admin/api/v1/chats/${CHAT_ID}`;

    // SUPPORT may suspend/activate...
    const suspend = await app.inject({
      method: 'POST',
      url: `${base}/suspend`,
      headers: auth(support),
      payload: { reason: 'spam' },
    });
    expect(suspend.statusCode).toBe(200);
    expect(sentMessages.some((m) => m.chatId === CHAT_ID)).toBe(true);

    // ...but NOT quota override / plan change (SUPERADMIN only).
    const overrideBySupport = await app.inject({
      method: 'POST',
      url: `${base}/quota-override`,
      headers: auth(support),
      payload: { transactions: 500, reason: 'vip' },
    });
    expect(overrideBySupport.statusCode).toBe(403);

    const deleteBySupport = await app.inject({
      method: 'POST',
      url: '/admin/api/v1/transactions/999999/delete',
      headers: auth(support),
    });
    expect(deleteBySupport.statusCode).toBe(403);

    // SUPERADMIN can override quota.
    const overrideBySuper = await app.inject({
      method: 'POST',
      url: `${base}/quota-override`,
      headers: auth(superadmin),
      payload: { transactions: 500, reason: 'vip' },
    });
    expect(overrideBySuper.statusCode).toBe(200);

    // Reactivate to leave the chat clean.
    await app.inject({ method: 'POST', url: `${base}/activate`, headers: auth(superadmin) });
  });

  it('writes an AuditLog row for every mutation (Rule #9)', async () => {
    const superadmin = (await login(SUPER_EMAIL)).token;
    await app.inject({
      method: 'POST',
      url: `/admin/api/v1/chats/${CHAT_ID}/service-message`,
      headers: auth(superadmin),
      payload: { text: 'hello operators' },
    });
    const rows = await adminPrisma.auditLog.count({
      where: { action: 'chat.service_message', targetId: CHAT_ID.toString() },
    });
    expect(rows).toBeGreaterThanOrEqual(1);
  });

  it('locks out after too many failed logins', async () => {
    setRateLimitRedis(memoryRedis());
    const email = 'lockme@admintest.local'; // no such admin — fails fast without argon2
    for (let i = 0; i < config.ADMIN_LOGIN_MAX_FAILURES; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/admin/api/v1/auth/login',
        payload: { email, password: 'wrong', totp: '123456' },
      });
      expect(res.statusCode).toBe(401);
    }
    const locked = await app.inject({
      method: 'POST',
      url: '/admin/api/v1/auth/login',
      payload: { email, password: 'wrong', totp: '123456' },
    });
    expect(locked.statusCode).toBe(429);
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const { refreshCookie } = await login(SUPER_EMAIL);

    // First rotation succeeds and returns a new refresh cookie.
    const first = await app.inject({
      method: 'POST',
      url: '/admin/api/v1/auth/refresh',
      headers: { cookie: refreshCookie },
    });
    expect(first.statusCode).toBe(200);
    const rotated = first.cookies.find((c) => c.name === 'admin_refresh');
    expect(rotated?.value).toBeTruthy();

    // Replaying the ORIGINAL (now-rotated) token is reuse → rejected.
    const replay = await app.inject({
      method: 'POST',
      url: '/admin/api/v1/auth/refresh',
      headers: { cookie: refreshCookie },
    });
    expect(replay.statusCode).toBe(401);

    // Reuse detection revoked the whole family, so the rotated token is dead too.
    const afterReuse = await app.inject({
      method: 'POST',
      url: '/admin/api/v1/auth/refresh',
      headers: { cookie: `admin_refresh=${rotated!.value}` },
    });
    expect(afterReuse.statusCode).toBe(401);
  });
});
