/**
 * Transaction Fix/Delete + PENDING confirm/edit/discard callbacks and the `/undo`, `/month`, `/week`
 * commands (docs/phases.md Phase 3). Telegram glue only — permission/scope decisions live in `core/`.
 * The acting chat is always `ctx.tenant` (loaded by the tenancy gate); a callback carries only a txId,
 * so a forged id from another chat resolves to nothing in the scoped repo (docs/testing.md §3).
 */
import type { InlineKeyboard } from 'grammy';
import { parseCallback, type TransactionView } from '@budget/shared';
import type { MyContext } from './context.js';
import {
  deleteTransaction,
  confirmPending,
  discardPending,
  authorizeFix,
  undoLast,
  type ActionOutcome,
  type TransactionWithCategory,
} from '../core/transactions.js';
import { monthRange, weekRange, spendingReport } from '../core/reports.js';
import { rememberCorrection } from '../correctionState.js';
import {
  toLang,
  confirmedKeyboard,
  confirmedText,
  removedText,
  undoneText,
  nothingToUndoText,
  fixPromptText,
  savedText,
  deletedText,
  discardedText,
  txGoneText,
  notAllowedText,
  spendingReportMessage,
  type Lang,
} from './replies.js';

/** Render a stored row as a display view (payer name isn't stored on the tx, so it's omitted). */
function viewOf(tx: TransactionWithCategory): TransactionView {
  return {
    txId: tx.id,
    amount: Number(tx.amount),
    currency: tx.currency,
    categoryCode: tx.category.code,
    payer: '',
    date: tx.txDate,
  };
}

/** Edit the tapped message's text; swallow "message can't be edited / unchanged" errors. */
async function editText(ctx: MyContext, text: string, keyboard?: InlineKeyboard): Promise<void> {
  try {
    await ctx.editMessageText(text, keyboard ? { reply_markup: keyboard } : undefined);
  } catch {
    // Message too old to edit, or identical — the state change already happened; ignore.
  }
}

/** Toast + no-op for a refused action (wrong chat / not permitted). */
async function refuse(
  ctx: MyContext,
  outcome: { status: 'not_found' } | { status: 'forbidden' },
  lang: Lang,
): Promise<void> {
  const text = outcome.status === 'forbidden' ? notAllowedText(lang) : txGoneText(lang);
  await ctx.answerCallbackQuery({ text });
}

/** Delete/discard share the same shape: mark the message removed + toast, or refuse. */
async function applyRemoval(
  ctx: MyContext,
  outcome: ActionOutcome,
  marker: '🗑' | '❌',
  toast: string,
  lang: Lang,
): Promise<void> {
  if (outcome.status !== 'ok') return refuse(ctx, outcome, lang);
  await editText(ctx, removedText(marker, viewOf(outcome.transaction)));
  await ctx.answerCallbackQuery({ text: toast });
}

export async function handleTxCallback(ctx: MyContext): Promise<void> {
  const data = ctx.callbackQuery?.data;
  const chat = ctx.tenant;
  const from = ctx.from;
  const parsed = data ? parseCallback(data) : null;
  if (!parsed || !chat || !from) {
    await ctx.answerCallbackQuery();
    return;
  }

  const lang = toLang(chat.language);
  const chatId = chat.id;
  const userId = BigInt(from.id);
  const { action, txId } = parsed;

  switch (action) {
    case 'del':
      return applyRemoval(
        ctx,
        await deleteTransaction(chatId, userId, txId),
        '🗑',
        deletedText(lang),
        lang,
      );

    case 'pdisc':
      return applyRemoval(
        ctx,
        await discardPending(chatId, userId, txId),
        '❌',
        discardedText(lang),
        lang,
      );

    case 'pconf': {
      const outcome = await confirmPending(chatId, userId, txId);
      if (outcome.status !== 'ok') return refuse(ctx, outcome, lang);
      await editText(
        ctx,
        confirmedText(viewOf(outcome.transaction)),
        confirmedKeyboard(txId, lang),
      );
      await ctx.answerCallbackQuery({ text: savedText(lang) });
      return;
    }

    case 'fix':
    case 'pedit': {
      const outcome = await authorizeFix(chatId, userId, txId);
      if (outcome.status !== 'ok') return refuse(ctx, outcome, lang);
      await ctx.answerCallbackQuery();
      // Post a force-reply prompt and remember which tx the reply corrects (worker re-extracts it).
      const sent = await ctx.reply(fixPromptText(lang), { reply_markup: { force_reply: true } });
      await rememberCorrection(String(chatId), sent.message_id, txId, String(from.id));
      return;
    }
  }
}

/** `/undo` — soft-delete the caller's most recent transaction. */
export async function handleUndo(ctx: MyContext): Promise<void> {
  const chat = ctx.tenant;
  const from = ctx.from;
  if (!chat || !from) return;
  const lang = toLang(chat.language);
  const removed = await undoLast(chat.id, BigInt(from.id));
  await ctx.reply(removed ? undoneText(viewOf(removed), lang) : nothingToUndoText(lang));
}

async function replyReport(ctx: MyContext, period: 'month' | 'week'): Promise<void> {
  const chat = ctx.tenant;
  if (!chat) return;
  const lang = toLang(chat.language);
  const range = (period === 'month' ? monthRange : weekRange)(new Date(), chat.timezone);
  const report = await spendingReport(chat.id, range, lang);
  await ctx.reply(spendingReportMessage(period, report, lang));
}

/** `/month` — spending summary for the current calendar month (chat timezone). */
export const handleMonth = (ctx: MyContext): Promise<void> => replyReport(ctx, 'month');

/** `/week` — spending summary for the current week (chat timezone). */
export const handleWeek = (ctx: MyContext): Promise<void> => replyReport(ctx, 'week');
