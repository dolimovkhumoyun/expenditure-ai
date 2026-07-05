/**
 * argon2id password hashing for admin accounts (docs/security.md §3). Verification is used by the login
 * route; hashing lives in the `admin:create` CLI, but is exported here so both share one config.
 */
import argon2 from 'argon2';

export function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, { type: argon2.argon2id });
}

/** Verify a password against a stored hash. Never throws — a malformed hash returns false. */
export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}
