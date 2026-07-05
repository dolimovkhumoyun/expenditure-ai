import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { PrismaClient, AdminRole } from '@prisma/client';
import argon2 from 'argon2';
import QRCode from 'qrcode';
// Import from the narrow /totp entry (otplib only) — NOT the barrel, which loads the full runtime
// config (BOT_TOKEN/REDIS_URL) that this standalone bootstrap CLI shouldn't require.
import { generateTotpSecret, totpAuthUrl } from '@budget/shared/totp';

/**
 * `pnpm admin:create <email> [--support] [--reset-totp]` — creates (or updates the password of) an
 * operator account with argon2 password hashing and TOTP 2FA (docs/admin-panel.md §2). On a first
 * enrollment (or `--reset-totp`) it prints the `otpauth://` URL and a scannable QR for the operator's
 * authenticator app. An existing account keeps its TOTP secret unless `--reset-totp` is passed.
 * Defaults to SUPERADMIN for the bootstrap operator.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const email = args.find((a) => !a.startsWith('--'));
  const role: AdminRole = args.includes('--support') ? AdminRole.SUPPORT : AdminRole.SUPERADMIN;
  const resetTotp = args.includes('--reset-totp');

  if (!email) {
    console.error('Usage: pnpm admin:create <email> [--support] [--reset-totp]');
    process.exit(1);
  }

  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    const rl = createInterface({ input: stdin, output: stdout });
    password = await rl.question(`Password for ${email}: `);
    rl.close();
  }
  if (!password || password.length < 8) {
    console.error('Password must be at least 8 characters.');
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const existing = await prisma.adminUser.findUnique({ where: { email } });

    // Keep the existing TOTP secret unless the account has none or --reset-totp was requested.
    const enrollTotp = resetTotp || !existing?.totpSecret;
    const totpSecret = enrollTotp ? generateTotpSecret() : existing!.totpSecret!;

    const admin = await prisma.adminUser.upsert({
      where: { email },
      create: { email, passwordHash, role, totpSecret },
      update: { passwordHash, role, totpSecret },
    });
    console.log(`\nAdmin ${admin.email} (${admin.role}) ready — id ${admin.id}.`);

    if (enrollTotp) {
      const url = totpAuthUrl(email, totpSecret);
      console.log('\nScan this QR in your authenticator app (Google Authenticator, 1Password, …):\n');
      console.log(await QRCode.toString(url, { type: 'terminal', small: true }));
      console.log(`Or enter the secret manually: ${totpSecret}`);
      console.log(`otpauth URL: ${url}\n`);
    } else {
      console.log('Existing TOTP secret kept (pass --reset-totp to re-enroll).\n');
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main();
