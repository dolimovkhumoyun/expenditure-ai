/**
 * JWT signing/verification for the admin API (docs/security.md §3). Two token types with separate
 * secrets: a short-lived access token (Authorization: Bearer) and a longer-lived refresh token (jti +
 * rotation family, stored httpOnly). Secrets come from the zod-validated config; in dev/test they may be
 * unset, so we fall back to a fixed dev secret (never used in production — the config superRefine forces
 * real secrets there).
 */
import jwt from 'jsonwebtoken';
import { config } from '@budget/shared';
import type { AdminRoleName } from '@budget/shared';

const DEV_ACCESS_SECRET = 'dev-access-secret-not-for-production';
const DEV_REFRESH_SECRET = 'dev-refresh-secret-not-for-production';

const accessSecret = (): string => config.ADMIN_JWT_SECRET ?? DEV_ACCESS_SECRET;
const refreshSecret = (): string => config.ADMIN_REFRESH_SECRET ?? DEV_REFRESH_SECRET;

export interface AccessClaims {
  sub: number; // adminUserId
  email: string;
  role: AdminRoleName;
}

export interface RefreshClaims {
  sub: number; // adminUserId
  jti: string; // AdminSession id
  familyId: string;
}

/** Access-token lifetime in seconds (for the login response `expiresIn`), parsed from ADMIN_ACCESS_TTL. */
export function accessTtlSeconds(): number {
  const m = /^(\d+)([smhd])$/.exec(config.ADMIN_ACCESS_TTL.trim());
  if (!m) return 900;
  const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
  return Number(m[1]) * (units[m[2]!] ?? 60);
}

export function signAccessToken(claims: AccessClaims): string {
  return jwt.sign(claims, accessSecret(), {
    expiresIn: config.ADMIN_ACCESS_TTL as jwt.SignOptions['expiresIn'],
  });
}

/** Verify an access token. Returns null on any error (expired, tampered, wrong secret). */
export function verifyAccessToken(token: string): AccessClaims | null {
  try {
    const payload = jwt.verify(token, accessSecret()) as jwt.JwtPayload;
    return { sub: Number(payload.sub), email: payload.email, role: payload.role };
  } catch {
    return null;
  }
}

export function signRefreshToken(claims: RefreshClaims): string {
  return jwt.sign(claims, refreshSecret(), {
    expiresIn: `${config.ADMIN_REFRESH_TTL_DAYS}d`,
  });
}

export function verifyRefreshToken(token: string): RefreshClaims | null {
  try {
    const payload = jwt.verify(token, refreshSecret()) as jwt.JwtPayload;
    return { sub: Number(payload.sub), jti: payload.jti as string, familyId: payload.familyId };
  } catch {
    return null;
  }
}
