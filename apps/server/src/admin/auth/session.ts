/**
 * Refresh-token sessions with rotation + reuse detection (docs/security.md §3). Each login opens a
 * session *family*; every refresh rotates the token, revoking the previous jti and minting a new one in
 * the same family. If a previously-rotated (revoked) refresh token is replayed, that's a stolen-token
 * signal — we revoke the entire family so both the attacker and the victim are logged out.
 *
 * The raw refresh token is never stored: we keep a sha256 of it and compare on rotation. All access is
 * via `adminPrisma` (the sanctioned cross-tenant client; AdminSession is not a tenant model).
 */
import { createHash, randomUUID } from 'node:crypto';
import { adminPrisma, type AdminUser } from '@budget/db';
import { config } from '@budget/shared';
import { signRefreshToken, verifyRefreshToken } from './jwt.js';

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

const refreshExpiry = (): Date =>
  new Date(Date.now() + config.ADMIN_REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000);

export interface IssuedSession {
  refreshToken: string;
  jti: string;
  familyId: string;
}

/** Open a brand-new session family for a freshly-authenticated admin. */
export async function issueSession(adminUserId: number): Promise<IssuedSession> {
  const jti = randomUUID();
  const familyId = randomUUID();
  const refreshToken = signRefreshToken({ sub: adminUserId, jti, familyId });
  await adminPrisma.adminSession.create({
    data: {
      id: jti,
      adminUserId,
      familyId,
      tokenHash: sha256(refreshToken),
      expiresAt: refreshExpiry(),
    },
  });
  return { refreshToken, jti, familyId };
}

export interface RotationResult {
  admin: AdminUser;
  session: IssuedSession;
}

/**
 * Validate + rotate a refresh token. Returns null on any invalid/expired token. Throws nothing on the
 * reuse path either — it revokes the family and returns null, so the caller responds 401 uniformly.
 */
export async function rotateSession(refreshToken: string): Promise<RotationResult | null> {
  const claims = verifyRefreshToken(refreshToken);
  if (!claims) return null;

  const session = await adminPrisma.adminSession.findUnique({ where: { id: claims.jti } });
  if (!session) return null;

  // Reuse detection: a replayed, already-rotated token → revoke the whole family, deny.
  if (session.revokedAt) {
    await revokeFamily(session.familyId);
    return null;
  }
  // Expiry or a hash mismatch (token tampered / not the one we issued) → deny.
  if (session.expiresAt.getTime() < Date.now() || session.tokenHash !== sha256(refreshToken)) {
    return null;
  }

  const admin = await adminPrisma.adminUser.findUnique({ where: { id: session.adminUserId } });
  if (!admin || !admin.isActive) return null;

  // Rotate: revoke the presented jti, mint a new one in the same family.
  const jti = randomUUID();
  const newRefresh = signRefreshToken({ sub: admin.id, jti, familyId: session.familyId });
  await adminPrisma.$transaction([
    adminPrisma.adminSession.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    }),
    adminPrisma.adminSession.create({
      data: {
        id: jti,
        adminUserId: admin.id,
        familyId: session.familyId,
        tokenHash: sha256(newRefresh),
        expiresAt: refreshExpiry(),
      },
    }),
  ]);

  return { admin, session: { refreshToken: newRefresh, jti, familyId: session.familyId } };
}

/** Revoke every live session in a family (logout, or a detected reuse). */
export async function revokeFamily(familyId: string): Promise<void> {
  await adminPrisma.adminSession.updateMany({
    where: { familyId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

/** Revoke the family owning a given refresh token (used by logout). No-op on an invalid token. */
export async function revokeByToken(refreshToken: string): Promise<void> {
  const claims = verifyRefreshToken(refreshToken);
  if (!claims) return;
  await revokeFamily(claims.familyId);
}
