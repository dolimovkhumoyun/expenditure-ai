import { test, expect } from '@playwright/test';
import { currentTotp } from '@budget/shared';
import { adminPrisma } from '@budget/db';
import { E2E_EMAIL, E2E_PASSWORD, E2E_TOTP_SECRET, E2E_CHAT_ID } from './fixtures';

/**
 * Operator smoke (docs/testing.md §4): login with TOTP → suspend a chat (reason required) → confirm the
 * bot would ignore it (persisted status = SUSPENDED, which the tenancy gate reads) → activate → quota
 * override → verify the audit log shows all three actions.
 */
test('operator smoke: login → suspend → activate → override → audit', async ({ page }) => {
  // Login (password + TOTP).
  await page.goto('/login');
  await page.getByPlaceholder('ops@example.com').fill(E2E_EMAIL);
  await page.getByPlaceholder('••••••••••••').fill(E2E_PASSWORD);
  await page.getByPlaceholder('000000').fill(currentTotp(E2E_TOTP_SECRET));
  await page.getByRole('button', { name: 'sign in' }).click();
  await expect(page).toHaveURL(/dashboard/);

  // Open the seeded chat.
  await page.goto(`/chats/${E2E_CHAT_ID}`);
  await expect(page.getByTestId('chat-status')).toContainText('ACTIVE');

  // Suspend (reason required).
  await page.getByTestId('suspend-btn').click();
  await page.getByTestId('suspend-reason').fill('e2e abuse');
  await page.getByTestId('suspend-confirm').click();
  await expect(page.getByTestId('chat-status')).toContainText('SUSPENDED');

  // The bot ignores the chat because its persisted status is SUSPENDED (tenancy gate input).
  const suspended = await adminPrisma.chat.findUnique({ where: { id: E2E_CHAT_ID } });
  expect(suspended?.status).toBe('SUSPENDED');

  // Activate.
  await page.getByTestId('activate-btn').click();
  await expect(page.getByTestId('chat-status')).toContainText('ACTIVE');

  // Quota override.
  await page.getByTestId('quota-btn').click();
  await page.getByTestId('quota-transactions').fill('999');
  await page.getByTestId('quota-reason').fill('e2e comp');
  await page.getByTestId('quota-confirm').click();
  await expect(page.getByTestId('quota-reason')).toHaveCount(0); // modal closed on success

  // Audit log shows all three actions.
  await page.goto('/audit');
  await expect(page.getByText('chat.suspend', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('chat.activate', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('chat.quota_override', { exact: false }).first()).toBeVisible();

  await adminPrisma.$disconnect();
});
