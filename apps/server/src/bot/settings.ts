/**
 * `/settings` command — owner/admin only. Re-opens the language/currency/timezone panel (reusing
 * the `set:*` callbacks). Runs after the tenancy middleware, so `ctx.tenant` is loaded.
 */
import { MemberRole } from '@budget/db';
import type { MyContext } from './context.js';
import { getMemberRole } from '../core/chats.js';
import { toLang, settingsMessage, setupKeyboard, notAllowedText } from './replies.js';

export async function handleSettings(ctx: MyContext): Promise<void> {
  const chat = ctx.tenant;
  const from = ctx.from;
  if (!chat || !from) return;

  const lang = toLang(chat.language);
  const role = await getMemberRole(chat.id, BigInt(from.id));
  if (role !== MemberRole.OWNER && role !== MemberRole.ADMIN) {
    await ctx.reply(notAllowedText(lang));
    return;
  }

  await ctx.reply(settingsMessage(chat), { reply_markup: setupKeyboard(chat) });
}
