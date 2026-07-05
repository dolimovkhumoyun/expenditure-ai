import { Bot } from 'grammy';
import {
  config,
  logger,
  toLang,
  voiceTooLongMessage,
  quotaReachedMessage,
  shouldSendQuotaNotice,
  supportUsageMessage,
  supportReceivedMessage,
  TX_CALLBACK_PATTERN,
  type MessageJob,
} from '@budget/shared';
import { createSupportTicket, type Chat } from '@budget/db';
import { enqueueMessage } from '../queue.js';
import { takeCorrection } from '../correctionState.js';
import { admit, type QuotaMetric } from '../core/quota.js';
import type { MyContext } from './context.js';
import { tenancyMiddleware } from './middleware.js';
import { handleMyChatMember, handleStart, handleSetCallback } from './onboarding.js';
import { handleSettings } from './settings.js';
import { handleTxCallback, handleUndo, handleMonth, handleWeek } from './transactions.js';

/**
 * Quota + global-budget gate, before enqueue (Hard Rule #5). Returns true to proceed. On a quota block
 * it posts one polite notice per day then stays silent; a budget block is always silent (§2–3).
 */
async function admitOrNotice(
  ctx: MyContext,
  chat: Chat,
  metric: QuotaMetric,
  increment = 1,
): Promise<boolean> {
  const result = await admit(chat, metric, increment);
  if (result.allowed) return true;
  if (result.reason === 'quota' && (await shouldSendQuotaNotice(chat.id))) {
    await ctx.reply(quotaReachedMessage(toLang(chat.language)));
  }
  logger.info({ chatId: String(chat.id), metric, reason: result.reason }, 'gated before enqueue');
  return false;
}

/**
 * Detect a Q&A question (docs/llm-pipeline.md §6): `/ask <question>`, a reply to one of the bot's own
 * messages, or an @mention of the bot. Returns the question text (mention/command stripped) or null.
 * Must be checked *after* correction detection — a Fix-prompt reply is also a reply to the bot.
 */
function detectQaQuestion(ctx: MyContext): string | null {
  const msg = ctx.message;
  const text = msg?.text;
  if (!text) return null;

  const ask = text.match(/^\/ask(?:@\w+)?\s+([\s\S]+)/i);
  if (ask?.[1]) return ask[1].trim();

  if (msg.reply_to_message?.from?.id === ctx.me.id) return text.trim();

  const uname = ctx.me.username?.toLowerCase();
  for (const e of msg.entities ?? []) {
    const isBotMention =
      (e.type === 'mention' &&
        text.slice(e.offset, e.offset + e.length).toLowerCase() === `@${uname}`) ||
      (e.type === 'text_mention' && e.user?.id === ctx.me.id);
    if (isBotMention) {
      const stripped = (text.slice(0, e.offset) + text.slice(e.offset + e.length)).trim();
      if (stripped) return stripped;
    }
  }
  return null;
}

/**
 * Telegram glue only — no business logic (module boundary, architecture.md §3).
 *
 * Registration order is significant:
 *   1. Onboarding events (`my_chat_member`, `/start`) run *before* the tenancy gate, since a fresh
 *      chat has no row yet.
 *   2. `tenancyMiddleware` loads the chat and drops anything that isn't onboarded + ACTIVE, then
 *      attaches it to `ctx.tenant`.
 *   3. Owner controls, commands and the message pipeline run only for gated chats.
 *
 * The `message:text` handler enqueues each message for the worker pipeline; a reply to a Fix prompt
 * is enqueued as a correction to the target transaction instead (Phase 3).
 */
export const bot = new Bot<MyContext>(config.BOT_TOKEN);

// 1. Onboarding — ahead of the tenancy gate.
bot.on('my_chat_member', handleMyChatMember);
bot.command('start', handleStart);

// 2. Tenancy gate — load chat, status gate, attach ctx.tenant.
bot.use(tenancyMiddleware);

// 3. Owner controls + commands + message pipeline (only for onboarded, ACTIVE chats).
bot.command('settings', handleSettings);
bot.command('undo', handleUndo);
bot.command('month', handleMonth);
bot.command('week', handleWeek);
bot.command('support', handleSupport);
bot.callbackQuery(/^set:/, handleSetCallback);

// Transaction Fix/Delete + PENDING confirm/edit/discard buttons (docs/llm-pipeline.md §7).
bot.callbackQuery(TX_CALLBACK_PATTERN, handleTxCallback);

bot.on('message:text', async (ctx) => {
  const chat = ctx.tenant;
  if (chat == null || ctx.from == null) return;
  const chatId = String(ctx.chat.id);

  const base = {
    updateId: ctx.update.update_id,
    chatId,
    userId: String(ctx.from.id),
    messageId: ctx.message.message_id,
    userName: ctx.from.first_name,
  } as const;

  // A reply to a pending Fix prompt (from the same user) becomes a correction to that transaction — an
  // edit, not new usage, so it skips the quota gate and is never treated as a Q&A question.
  const replyTo = ctx.message.reply_to_message?.message_id;
  const correctionTxId =
    replyTo != null ? await takeCorrection(chatId, replyTo, String(ctx.from.id)) : null;
  if (correctionTxId != null) {
    await enqueueMessage({ ...base, source: 'TEXT', text: ctx.message.text, correctionTxId });
    logger.info({ ...idLog(base), correction: true }, 'enqueued message');
    return;
  }

  // Q&A trigger (/ask, @mention, reply-to-bot) → tool-calling loop in the worker.
  const question = detectQaQuestion(ctx);
  if (question != null) {
    if (!(await admitOrNotice(ctx, chat, 'qaRequests'))) return;
    await enqueueMessage({ ...base, source: 'QA', text: question });
    logger.info({ ...idLog(base), qa: true }, 'enqueued question');
    return;
  }

  // Ordinary message → counts against the transactions quota.
  if (!(await admitOrNotice(ctx, chat, 'transactions'))) return;
  await enqueueMessage({ ...base, source: 'TEXT', text: ctx.message.text });
  // Log ids/metadata only — never message text (Hard Rule #10).
  logger.info(idLog(base), 'enqueued message');
});

/**
 * `/support <message>` (docs/admin-panel.md §5): open a lightweight support ticket visible in the admin
 * panel, then confirm receipt. Runs after the tenancy gate, so `ctx.tenant` is the ACTIVE chat. An empty
 * command shows usage. The ticket text is user content, so it's never logged (Hard Rule #10).
 */
async function handleSupport(ctx: MyContext): Promise<void> {
  const chat = ctx.tenant;
  if (chat == null || ctx.from == null) return;
  const lang = toLang(chat.language);
  const text = String(ctx.match ?? '').trim();
  if (!text) {
    await ctx.reply(supportUsageMessage(lang));
    return;
  }
  await createSupportTicket(chat.id, BigInt(ctx.from.id), text);
  await ctx.reply(supportReceivedMessage(lang));
  logger.info({ chatId: String(chat.id), userId: String(ctx.from.id) }, 'support ticket opened');
}

/** Ids/metadata subset safe to log (never message text — Hard Rule #10). */
function idLog(base: { updateId: number; chatId: string; messageId: number }): {
  updateId: number;
  chatId: string;
  messageId: number;
} {
  return { updateId: base.updateId, chatId: base.chatId, messageId: base.messageId };
}

/**
 * Voice notes (docs/llm-pipeline.md §5). The webhook does no heavy work (Hard Rule #4): the 2-minute
 * cap is a zero-cost gate on the update's `duration` — over-cap notes are politely rejected and never
 * enqueued (mirrors the quota gate, Hard Rule #5). Otherwise the `file_id` is forwarded; the worker
 * downloads + transcribes. Music/audio files (`message:audio`) are intentionally not handled → silent.
 */
bot.on('message:voice', async (ctx) => {
  const voice = ctx.message.voice;
  const chat = ctx.tenant;
  if (ctx.from == null || chat == null) return;

  if (voice.duration > config.VOICE_MAX_SECONDS) {
    const lang = toLang(chat.language);
    await ctx.reply(voiceTooLongMessage(lang));
    logger.info(
      { chatId: String(ctx.chat.id), messageId: ctx.message.message_id, duration: voice.duration },
      'voice over cap — rejected',
    );
    return;
  }

  // Reserve the minutes this note would consume before any Whisper cost is incurred (Hard Rule #5).
  if (!(await admitOrNotice(ctx, chat, 'voiceMinutes', voice.duration / 60))) return;

  const job: MessageJob = {
    updateId: ctx.update.update_id,
    chatId: String(ctx.chat.id),
    userId: String(ctx.from.id),
    messageId: ctx.message.message_id,
    source: 'VOICE',
    userName: ctx.from.first_name,
    fileId: voice.file_id,
    voiceDuration: voice.duration,
  };

  await enqueueMessage(job);
  logger.info(
    {
      updateId: job.updateId,
      chatId: job.chatId,
      messageId: job.messageId,
      duration: voice.duration,
    },
    'enqueued voice message',
  );
});

/**
 * Receipt photos (docs/llm-pipeline.md §4). Telegram glue only (Hard Rule #4): pick the
 * largest-resolution size and forward its `file_id`; the worker downloads it and runs Gemini vision.
 * A caption rides along as `text` and is used only as an extraction hint (never the source of truth).
 * The quota gate lands in Phase 6 — this mirrors the voice path, which enqueues without one today.
 */
bot.on('message:photo', async (ctx) => {
  const chat = ctx.tenant;
  if (ctx.from == null || chat == null) return;
  const photos = ctx.message.photo;
  const largest = photos[photos.length - 1]; // Telegram orders sizes ascending.
  if (largest == null) return;

  // Reserve the receipt slot before any Gemini cost is incurred (Hard Rule #5).
  if (!(await admitOrNotice(ctx, chat, 'receipts'))) return;

  const caption = ctx.message.caption;
  const job: MessageJob = {
    updateId: ctx.update.update_id,
    chatId: String(ctx.chat.id),
    userId: String(ctx.from.id),
    messageId: ctx.message.message_id,
    source: 'RECEIPT',
    userName: ctx.from.first_name,
    fileId: largest.file_id,
    ...(caption ? { text: caption } : {}),
  };

  await enqueueMessage(job);
  // Log ids/metadata only — never the caption text (Hard Rule #10).
  logger.info(
    {
      updateId: job.updateId,
      chatId: job.chatId,
      messageId: job.messageId,
      hasCaption: caption != null,
    },
    'enqueued receipt photo',
  );
});

bot.catch((err) => {
  logger.error({ err: err.message, updateId: err.ctx.update.update_id }, 'bot error');
});
