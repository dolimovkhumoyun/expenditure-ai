/**
 * TOTP (2FA) helpers (docs/security.md §3). Pure wrappers around otplib — no secrets, no I/O — so the
 * `admin:create` CLI (enrollment) and the server auth route (verification) share one implementation.
 * The shared secret is stored on `AdminUser.totpSecret`; the panel login requires a valid 6-digit code.
 */
import { authenticator } from 'otplib';

/** Issuer label shown in the operator's authenticator app. */
const TOTP_ISSUER = 'Family Budget Admin';

/** Generate a fresh base32 TOTP shared secret (stored on the AdminUser row). */
export function generateTotpSecret(): string {
  return authenticator.generateSecret();
}

/** Generate the current 6-digit code for a secret (test/e2e helper — the app only ever verifies). */
export function currentTotp(secret: string): string {
  return authenticator.generate(secret);
}

/** Verify a 6-digit code against a secret. Tolerates the default ±1 step clock drift. */
export function verifyTotp(secret: string, token: string): boolean {
  try {
    return authenticator.check(token.trim(), secret);
  } catch {
    return false;
  }
}

/** Build the `otpauth://` enrollment URL (render as a QR for the operator to scan). */
export function totpAuthUrl(email: string, secret: string): string {
  return authenticator.keyuri(email, TOTP_ISSUER, secret);
}
