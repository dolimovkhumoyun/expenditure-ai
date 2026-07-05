/**
 * Chat business logic — no Telegram/HTTP imports (module boundary, CLAUDE.md). Tenant models are
 * touched only through the scoped repositories from `@budget/db`.
 */
import { prisma, forChat, type Chat, type ChatStatus, type MemberRole } from '@budget/db';

/** Settings a chat owner/admin can change from the setup buttons or `/settings`. */
export interface ChatSettingsPatch {
  language?: string;
  defaultCurrency?: string;
  timezone?: string;
}

/** Load a chat by its Telegram id, or `null` if it was never onboarded. Chat is the tenant root. */
export function loadChat(chatId: bigint): Promise<Chat | null> {
  return prisma.chat.findUnique({ where: { id: chatId } });
}

/** Apply a settings patch and return the updated chat. */
export function updateChatSettings(chatId: bigint, patch: ChatSettingsPatch): Promise<Chat> {
  return prisma.chat.update({ where: { id: chatId }, data: patch });
}

/** Transition a chat's lifecycle status (e.g. LEFT when the bot is removed). */
export function setChatStatus(
  chatId: bigint,
  status: ChatStatus,
  suspendReason?: string,
): Promise<Chat> {
  return prisma.chat.update({
    where: { id: chatId },
    data: { status, suspendReason: suspendReason ?? null },
  });
}

/** The caller's role in the chat, or `null` if they aren't a member yet. */
export async function getMemberRole(chatId: bigint, userId: bigint): Promise<MemberRole | null> {
  const member = await forChat(chatId).members.get(userId);
  return member?.role ?? null;
}
