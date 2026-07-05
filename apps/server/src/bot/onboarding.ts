/**
 * Onboarding + setup-button handlers — Telegram glue only (module boundary). DB work is delegated
 * to core/. Registered ahead of the tenancy middleware so a fresh chat can be onboarded.
 */
import { ChatStatus, MemberRole } from '@budget/db';
import { logger, CURRENCIES } from '@budget/shared';
import type { MyContext } from './context.js';
import { onboardChat } from '../core/onboarding.js';
import { setChatStatus, getMemberRole, updateChatSettings } from '../core/chats.js';
import {
  toLang,
  welcomeMessage,
  howItWorksMessage,
  setupKeyboard,
  settingsSavedText,
  notAllowedText,
  type Lang,
} from './replies.js';

const IN_CHAT = new Set(['member', 'administrator', 'creator']);

/** Send the welcome + setup keyboard, then the "how it works" primer. */
async function sendOnboardingMessages(ctx: MyContext, lang: Lang, keyboardChat: Parameters<typeof setupKeyboard>[0]): Promise<void> {
  await ctx.reply(welcomeMessage(lang), { reply_markup: setupKeyboard(keyboardChat) });
  await ctx.reply(howItWorksMessage(lang));
}

/** Bot added to / removed from a group (docs/tenancy.md §1). */
export async function handleMyChatMember(ctx: MyContext): Promise<void> {
  const upd = ctx.myChatMember;
  const from = ctx.from;
  if (!upd || !from || !ctx.chat) return;

  const wasIn = IN_CHAT.has(upd.old_chat_member.status);
  const nowIn = IN_CHAT.has(upd.new_chat_member.status);
  const chatId = BigInt(ctx.chat.id);

  if (!wasIn && nowIn) {
    const title = ('title' in ctx.chat && ctx.chat.title) || from.first_name;
    const { chat } = await onboardChat({
      chatId,
      title,
      type: ctx.chat.type,
      adderId: BigInt(from.id),
      adderFirstName: from.first_name,
      adderUsername: from.username,
      adderLanguageCode: from.language_code,
    });
    logger.info({ chatId: String(chatId) }, 'chat onboarded');
    await sendOnboardingMessages(ctx, toLang(chat.language), chat);
    return;
  }

  if (wasIn && !nowIn) {
    await setChatStatus(chatId, ChatStatus.LEFT);
    logger.info({ chatId: String(chatId) }, 'chat left');
  }
}

/** `/start` in a private chat — personal budgeting as a single-member "chat". */
export async function handleStart(ctx: MyContext): Promise<void> {
  const from = ctx.from;
  if (!from || ctx.chat?.type !== 'private') return; // groups onboard via my_chat_member

  const { chat } = await onboardChat({
    chatId: BigInt(ctx.chat.id),
    title: from.first_name,
    type: 'private',
    adderId: BigInt(from.id),
    adderFirstName: from.first_name,
    adderUsername: from.username,
    adderLanguageCode: from.language_code,
  });
  logger.info({ chatId: String(ctx.chat.id) }, 'private chat onboarded');
  await sendOnboardingMessages(ctx, toLang(chat.language), chat);
}

/** Setup / settings buttons: `set:lang:<v>`, `set:cur:<v>`, `set:tz:<v>` (owner/admin only). */
export async function handleSetCallback(ctx: MyContext): Promise<void> {
  const data = ctx.callbackQuery?.data;
  const from = ctx.from;
  if (!data || !from || !ctx.chat) {
    await ctx.answerCallbackQuery();
    return;
  }

  const chatId = BigInt(ctx.chat.id);
  const lang = toLang(ctx.tenant?.language);
  const role = await getMemberRole(chatId, BigInt(from.id));
  if (role !== MemberRole.OWNER && role !== MemberRole.ADMIN) {
    await ctx.answerCallbackQuery({ text: notAllowedText(lang) });
    return;
  }

  const [, kind, value] = data.split(':');
  const patch =
    kind === 'lang'
      ? { language: value }
      : // Guard against a stale keyboard offering a currency we no longer support (e.g. an old RUB button).
        kind === 'cur' && (CURRENCIES as readonly string[]).includes(value ?? '')
        ? { defaultCurrency: value }
        : kind === 'tz'
          ? { timezone: value }
          : null;
  if (!patch) {
    await ctx.answerCallbackQuery();
    return;
  }

  const chat = await updateChatSettings(chatId, patch);
  await ctx.answerCallbackQuery({ text: settingsSavedText(toLang(chat.language)) });
  try {
    await ctx.editMessageReplyMarkup({ reply_markup: setupKeyboard(chat) });
  } catch {
    // Message too old to edit — the setting is saved regardless.
  }
}
