import { Bot } from 'grammy';
import { config, logger, type MessageJob } from '@budget/shared';
import { enqueueMessage } from './queue.js';

/**
 * Telegram glue only — no business logic (module boundary, architecture.md §3).
 *
 * On any text message it builds the shared job payload and enqueues it, then returns immediately
 * (mirrors the production webhook fast-ack rule, Hard Rule #4). All processing is in the worker.
 *
 * PHASE0-SCAFFOLD: reacting to every message is a temporary round-trip proof. The classifier +
 * silence rule (Hard Rule #8) replace this in Phase 2.
 */
export const bot = new Bot(config.BOT_TOKEN);

bot.on('message:text', async (ctx) => {
  const job: MessageJob = {
    updateId: ctx.update.update_id,
    chatId: String(ctx.chat.id),
    userId: String(ctx.from.id),
    messageId: ctx.message.message_id,
    source: 'TEXT',
    text: ctx.message.text,
  };

  await enqueueMessage(job);
  // Log ids/metadata only — never message text (Hard Rule #10).
  logger.info(
    { updateId: job.updateId, chatId: job.chatId, messageId: job.messageId },
    'enqueued message',
  );
});

bot.catch((err) => {
  logger.error({ err: err.message, updateId: err.ctx.update.update_id }, 'bot error');
});
