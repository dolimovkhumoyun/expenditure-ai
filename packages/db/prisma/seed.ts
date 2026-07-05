import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';
import { DEFAULT_CATEGORIES } from '@budget/shared/categories';

/**
 * Phase 0 seed (docs/database.md §2): a single dev/test chat with the default category template,
 * plus one operator admin user. Idempotent — safe to re-run.
 *
 * Real chats seed their own categories on onboarding (Phase 1) using the same DEFAULT_CATEGORIES
 * template, so codes/names never drift.
 */
const prisma = new PrismaClient();

/** Fixed id for the local dev/test chat so seeding is stable and idempotent. */
const DEV_CHAT_ID = -1000000000001n;

async function main(): Promise<void> {
  const chat = await prisma.chat.upsert({
    where: { id: DEV_CHAT_ID },
    create: {
      id: DEV_CHAT_ID,
      title: 'Dev Test Chat',
      type: 'supergroup',
      onboardedAt: new Date(),
    },
    update: {},
  });

  await prisma.category.createMany({
    data: DEFAULT_CATEGORIES.map((c) => ({ ...c, chatId: chat.id })),
    skipDuplicates: true,
  });

  const email = process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com';
  const password = process.env.SEED_ADMIN_PASSWORD ?? 'change-me-in-dev';
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  // A fixed dev/test TOTP secret (overridable) so the Playwright smoke can compute valid codes.
  const totpSecret = process.env.SEED_ADMIN_TOTP_SECRET ?? 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  await prisma.adminUser.upsert({
    where: { email },
    create: { email, passwordHash, role: 'SUPERADMIN', totpSecret },
    update: { totpSecret },
  });

  console.log(
    `Seed complete: chat ${chat.id}, ${DEFAULT_CATEGORIES.length} categories, admin ${email} (TOTP enrolled).`,
  );
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
