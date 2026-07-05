/**
 * Login brute-force lockout (docs/security.md §3). Thin policy layer over the shared Redis failure
 * counter: after `ADMIN_LOGIN_MAX_FAILURES` failed attempts an email is locked until the counter's TTL
 * expires. Fail-open (Redis down ⇒ never lock) like the rest of the abuse-control layer.
 */
import { config, getLoginFailures, incrLoginFailures, clearLoginFailures } from '@budget/shared';

/** True if the email has hit the failure ceiling and should be refused before checking credentials. */
export async function isLockedOut(email: string): Promise<boolean> {
  const fails = await getLoginFailures(email);
  return fails >= config.ADMIN_LOGIN_MAX_FAILURES;
}

/** Record a failed attempt; returns the new failure count. */
export function recordFailure(email: string): Promise<number> {
  return incrLoginFailures(email);
}

/** Clear the counter after a successful login. */
export function clearFailures(email: string): Promise<void> {
  return clearLoginFailures(email);
}
