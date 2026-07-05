/**
 * Onboarding business logic (docs/tenancy.md §1) — no Telegram imports (module boundary).
 *
 * Given a chat and the user who added the bot, this upserts the Chat (tenant root), registers the
 * adder as OWNER, and seeds the default categories. Idempotent: re-adding the bot re-activates the
 * chat without duplicating categories or demoting the owner.
 */
import {
  prisma,
  forChat,
  Plan,
  ChatStatus,
  MemberRole,
  type Chat,
} from '@budget/db';
import { DEFAULT_CATEGORIES } from '@budget/shared';

export interface OnboardChatInput {
  chatId: bigint;
  title: string;
  type: string;
  adderId: bigint;
  adderFirstName: string;
  adderUsername?: string;
  adderLanguageCode?: string;
}

export interface OnboardChatResult {
  chat: Chat;
  /** True when this call completed onboarding for the first time (fresh chat). */
  isNew: boolean;
}

export async function onboardChat(input: OnboardChatInput): Promise<OnboardChatResult> {
  const existing = await prisma.chat.findUnique({ where: { id: input.chatId } });
  const isNew = existing?.onboardedAt == null;

  const chat = await prisma.chat.upsert({
    where: { id: input.chatId },
    create: {
      id: input.chatId,
      title: input.title,
      type: input.type,
      status: ChatStatus.ACTIVE,
      plan: Plan.FREE,
      onboardedAt: new Date(),
    },
    update: {
      title: input.title,
      status: ChatStatus.ACTIVE,
      // Re-adding an old chat: stamp onboardedAt only if it was never set.
      ...(isNew ? { onboardedAt: new Date() } : {}),
    },
  });

  await prisma.user.upsert({
    where: { id: input.adderId },
    create: {
      id: input.adderId,
      firstName: input.adderFirstName,
      username: input.adderUsername,
      languageCode: input.adderLanguageCode,
    },
    update: { firstName: input.adderFirstName, username: input.adderUsername },
  });

  const repo = forChat(input.chatId);
  await repo.members.upsert(input.adderId, MemberRole.OWNER);

  // Seed the default category template only when the chat has none (idempotent re-add).
  const categories = await repo.categories.listActive();
  if (categories.length === 0) {
    await repo.categories.createMany([...DEFAULT_CATEGORIES]);
  }

  return { chat, isNew };
}
