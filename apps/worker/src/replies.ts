/**
 * Worker-side reply copy + inline keyboards (docs/llm-pipeline.md §7). Telegram-facing formatting for
 * the confirmation, PENDING clarification, and parse-error messages, in the chat's language. The line
 * text + button labels come from the shared, framework-free renderer so the server (Fix/Delete,
 * PENDING confirm, corrections) formats transactions identically; here we wrap them in grammY buttons.
 */
import { InlineKeyboard } from 'grammy';
import {
  buildCallback,
  transactionLine,
  parseErrorMessage,
  toLang,
  FIX_LABEL,
  DELETE_LABEL,
  CONFIRM_LABEL,
  EDIT_LABEL,
  DISCARD_LABEL,
  PENDING_QUESTION,
  type Lang,
  type TransactionView,
} from '@budget/shared';

export { toLang, parseErrorMessage };
export type { Lang, TransactionView };

export interface Reply {
  text: string;
  keyboard: InlineKeyboard;
}

/** Fix/Delete keyboard for a CONFIRMED transaction. */
export function confirmedKeyboard(txId: number, lang: Lang): InlineKeyboard {
  return new InlineKeyboard()
    .text(FIX_LABEL[lang], buildCallback('fix', txId))
    .text(DELETE_LABEL[lang], buildCallback('del', txId));
}

/** Confirmed-transaction reply with Fix/Delete buttons. */
export function confirmedReply(v: TransactionView, lang: Lang): Reply {
  return {
    text: `✅ ${transactionLine(v)}`,
    keyboard: confirmedKeyboard(v.txId, lang),
  };
}

/** Low-confidence reply: clarifying question + confirm/edit/discard buttons (PENDING flow). */
export function pendingReply(v: TransactionView, lang: Lang): Reply {
  return {
    text: `🤔 ${transactionLine(v)}\n${PENDING_QUESTION[lang]}`,
    keyboard: new InlineKeyboard()
      .text(CONFIRM_LABEL[lang], buildCallback('pconf', v.txId))
      .text(EDIT_LABEL[lang], buildCallback('pedit', v.txId))
      .text(DISCARD_LABEL[lang], buildCallback('pdisc', v.txId)),
  };
}
