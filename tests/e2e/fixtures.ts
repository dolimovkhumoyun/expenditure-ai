/** Shared constants for the Playwright admin smoke (global setup seeds these; the spec drives them). */
export const E2E_EMAIL = 'e2e@admin.local';
export const E2E_PASSWORD = 'e2ePassword123';
/** Fixed base32 TOTP secret so the spec can compute a valid code via `currentTotp`. */
export const E2E_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
/** A dedicated chat the smoke suspends/activates (kept off the shared dev chat id). */
export const E2E_CHAT_ID = -9200000000001n;
