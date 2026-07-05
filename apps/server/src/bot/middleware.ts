/**
 * Tenancy middleware (docs/tenancy.md §"Chat Lifecycle") — Telegram glue only.
 *
 * Runs on the message-processing path: loads the chat, gates on status, rate-limits the flood, and
 * attaches the ACTIVE chat to `ctx.tenant`. Onboarding events (`my_chat_member`) and `/start` are
 * registered ahead of this middleware, so a not-yet-onboarded chat reaching here is silently ignored
 * (Hard Rule #8).
 *
 * Rate limiting (per-chat + per-user token buckets, docs/tenancy.md §3) lives here because it is
 * type-agnostic; the per-metric **quota** gate is applied per message-type in the enqueue handlers
 * (it depends on which counter the message would consume). Both run before enqueueing (Hard Rule #5).
 */
import type { NextFunction } from 'grammy';
import { ChatStatus } from '@budget/db';
import { RATE_LIMITS, takeToken, logger } from '@budget/shared';
import type { MyContext } from './context.js';
import { loadChat } from '../core/chats.js';

export async function tenancyMiddleware(ctx: MyContext, next: NextFunction): Promise<void> {
  const chatId = ctx.chat?.id;
  if (chatId == null) return; // updates without a chat context are not part of the pipeline

  const chat = await loadChat(BigInt(chatId));

  // Not onboarded, removed, or suspended → drop silently (SUSPENDED user-facing notice: Phase 5).
  if (!chat || chat.status !== ChatStatus.ACTIVE) return;

  // Rate limit only message-bearing updates (the flood vector); callback taps pass through so buttons
  // never appear dead. Excess is dropped from the pipeline — the chat keeps working (docs/tenancy.md §3).
  if (ctx.message != null) {
    const userId = ctx.from?.id;
    const [chatOk, userOk] = await Promise.all([
      takeToken(`rl:chat:${chatId}`, RATE_LIMITS.chat.capacity, RATE_LIMITS.chat.refillPerMin),
      userId != null
        ? takeToken(`rl:user:${userId}`, RATE_LIMITS.user.capacity, RATE_LIMITS.user.refillPerMin)
        : Promise.resolve(true),
    ]);
    if (!chatOk || !userOk) {
      logger.info(
        { chatId: String(chatId), userId: userId != null ? String(userId) : undefined },
        'rate limited — dropped',
      );
      return;
    }
  }

  ctx.tenant = chat;
  await next();
}
