/**
 * Playwright global setup (docs/testing.md §4): seed a known SUPERADMIN (with a fixed TOTP secret so the
 * spec can compute a valid code) and a dedicated ACTIVE chat for the suspend/activate/override flow.
 * Idempotent — safe to re-run.
 */
import argon2 from 'argon2';
import { adminPrisma } from '@budget/db';
import { E2E_EMAIL, E2E_PASSWORD, E2E_TOTP_SECRET, E2E_CHAT_ID } from './fixtures';

export default async function globalSetup(): Promise<void> {
  const passwordHash = await argon2.hash(E2E_PASSWORD, { type: argon2.argon2id });
  await adminPrisma.adminUser.upsert({
    where: { email: E2E_EMAIL },
    create: { email: E2E_EMAIL, passwordHash, role: 'SUPERADMIN', totpSecret: E2E_TOTP_SECRET },
    update: { passwordHash, totpSecret: E2E_TOTP_SECRET, isActive: true },
  });
  await adminPrisma.chat.upsert({
    where: { id: E2E_CHAT_ID },
    create: {
      id: E2E_CHAT_ID,
      title: 'E2E Smoke Chat',
      type: 'supergroup',
      status: 'ACTIVE',
      onboardedAt: new Date(),
    },
    update: { status: 'ACTIVE', suspendReason: null },
  });
  await adminPrisma.$disconnect();
}
