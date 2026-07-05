/**
 * All bot copy in uz/ru/en + inline keyboard builders (CLAUDE.md "Language & UX Notes").
 * Telegram glue only — no business logic. Replies use the chat's configured language.
 */
import { InlineKeyboard } from 'grammy';
import type { Chat } from '@budget/db';
import {
  buildCallback,
  transactionLine,
  formatAmount,
  toLang,
  CURRENCIES,
  FIX_LABEL,
  DELETE_LABEL,
  CATEGORY_EMOJI,
  type Lang,
  type TransactionView,
} from '@budget/shared';
import type { SpendingReport } from '../core/reports.js';

// `Lang`/`toLang` live in @budget/shared (shared with the worker); re-exported so onboarding/settings
// keep importing them from here.
export { toLang };
export type { Lang };

const WELCOME: Record<Lang, string> = {
  uz: '👋 Salom! Men oilaviy budjet botiman. Xabar, ovozli xabar va chek rasmlaridan xarajatlarni yozib boraman.\n\nBoshlash uchun quyidan til, valyuta va vaqt mintaqasini tanlang.',
  ru: '👋 Привет! Я бот семейного бюджета. Записываю расходы из сообщений, голосовых и фото чеков.\n\nЧтобы начать, выберите ниже язык, валюту и часовой пояс.',
  en: "👋 Hi! I'm your family budget bot. I log expenses from messages, voice notes and receipt photos.\n\nTo get started, pick your language, currency and timezone below.",
};

const HOW_IT_WORKS: Record<Lang, string> = {
  uz: 'Shunchaki nima sarflaganingizni yozing, masalan:\n• 120 ming taksi\n• 50к oziq-ovqat\n• kofe 25000\n\nMen avtomatik yozib qoʻyaman. Soʻrashingiz ham mumkin: «bu oy oziq-ovqatga qancha sarfladik?»',
  ru: 'Просто напишите, что потратили, например:\n• 120 ming такси\n• 50к продукты\n• кофе 25000\n\nЯ запишу автоматически. Можно спросить: «сколько потратили на продукты в этом месяце?»',
  en: 'Just write what you spent, e.g.:\n• 120 ming taxi\n• 50к groceries\n• coffee 25000\n\nI log it automatically. You can also ask: "how much did we spend on food this month?"',
};

const SETTINGS_TITLE: Record<Lang, string> = {
  uz: '⚙️ Sozlamalar',
  ru: '⚙️ Настройки',
  en: '⚙️ Settings',
};

const SETTINGS_SAVED: Record<Lang, string> = {
  uz: 'Saqlandi ✅',
  ru: 'Сохранено ✅',
  en: 'Saved ✅',
};

const NOT_ALLOWED: Record<Lang, string> = {
  uz: 'Buni faqat guruh egasi yoki administratori oʻzgartira oladi.',
  ru: 'Это может изменить только владелец или администратор группы.',
  en: 'Only the group owner or an admin can change this.',
};

// Currency options come from the single source of truth in @budget/shared (re-exported for callers).
export { CURRENCIES };
export const TIMEZONES = ['Asia/Tashkent', 'Asia/Almaty', 'Europe/Moscow'] as const;

export const welcomeMessage = (lang: Lang): string => WELCOME[lang];
export const howItWorksMessage = (lang: Lang): string => HOW_IT_WORKS[lang];
export const settingsSavedText = (lang: Lang): string => SETTINGS_SAVED[lang];
export const notAllowedText = (lang: Lang): string => NOT_ALLOWED[lang];

export function settingsMessage(chat: Chat): string {
  const lang = toLang(chat.language);
  return `${SETTINGS_TITLE[lang]}\n🌐 ${chat.language}   💱 ${chat.defaultCurrency}   🕒 ${chat.timezone}`;
}

const mark = (label: string, selected: boolean): string => (selected ? `✅ ${label}` : label);

/**
 * Inline keyboard for language / currency / timezone, marking the chat's current selection.
 * Callback data scheme: `set:lang:<v>`, `set:cur:<v>`, `set:tz:<v>`.
 */
export function setupKeyboard(chat: Chat): InlineKeyboard {
  const kb = new InlineKeyboard();

  kb.text(mark("🇺🇿 O'zbek", chat.language === 'uz'), 'set:lang:uz')
    .text(mark('🇷🇺 Русский', chat.language === 'ru'), 'set:lang:ru')
    .text(mark('🇬🇧 English', chat.language === 'en'), 'set:lang:en')
    .row();

  for (const c of CURRENCIES) kb.text(mark(c, chat.defaultCurrency === c), `set:cur:${c}`);
  kb.row();

  for (const tz of TIMEZONES) {
    const short = tz.split('/')[1] ?? tz;
    kb.text(mark(short, chat.timezone === tz), `set:tz:${tz}`);
  }

  return kb;
}

// ── Phase 3: corrections, commands, PENDING ────────────────────────────────

const FIX_PROMPT: Record<Lang, string> = {
  uz: 'Nimani tuzatay? Shu xabarga javob tarzida to‘g‘ri variantni yozing (masalan: «taksi 30000»).',
  ru: 'Что исправить? Ответьте на это сообщение правильным вариантом (например: «такси 30000»).',
  en: 'What should I change? Reply to this message with the correction (e.g. "taxi 30000").',
};

const DELETED: Record<Lang, string> = { uz: 'O‘chirildi', ru: 'Удалено', en: 'Deleted' };
const DISCARDED: Record<Lang, string> = { uz: 'Bekor qilindi', ru: 'Отменено', en: 'Discarded' };
const SAVED: Record<Lang, string> = { uz: 'Saqlandi ✅', ru: 'Сохранено ✅', en: 'Saved ✅' };
const TX_GONE: Record<Lang, string> = {
  uz: 'Bu yozuv topilmadi.',
  ru: 'Эта запись не найдена.',
  en: 'That entry no longer exists.',
};
const NOTHING_TO_UNDO: Record<Lang, string> = {
  uz: 'Bekor qiladigan yozuv yo‘q.',
  ru: 'Нечего отменять.',
  en: 'Nothing to undo.',
};
const NO_DATA: Record<Lang, string> = {
  uz: 'Bu davr uchun xarajatlar yo‘q.',
  ru: 'За этот период расходов нет.',
  en: 'No expenses for this period.',
};

const MONTH_TITLE: Record<Lang, string> = {
  uz: '📊 Shu oy',
  ru: '📊 Этот месяц',
  en: '📊 This month',
};
const WEEK_TITLE: Record<Lang, string> = {
  uz: '📊 Shu hafta',
  ru: '📊 Эта неделя',
  en: '📊 This week',
};

export const fixPromptText = (lang: Lang): string => FIX_PROMPT[lang];
export const deletedText = (lang: Lang): string => DELETED[lang];
export const discardedText = (lang: Lang): string => DISCARDED[lang];
export const savedText = (lang: Lang): string => SAVED[lang];
export const txGoneText = (lang: Lang): string => TX_GONE[lang];
export const nothingToUndoText = (lang: Lang): string => NOTHING_TO_UNDO[lang];

/** Fix/Delete keyboard for a CONFIRMED transaction (mirrors the worker's confirmation buttons). */
export function confirmedKeyboard(txId: number, lang: Lang): InlineKeyboard {
  return new InlineKeyboard()
    .text(FIX_LABEL[lang], buildCallback('fix', txId))
    .text(DELETE_LABEL[lang], buildCallback('del', txId));
}

/** `✅ <line>` — a freshly confirmed transaction (used when a PENDING entry is accepted). */
export const confirmedText = (view: TransactionView): string => `✅ ${transactionLine(view)}`;

/** `🗑 <line>` / `❌ <line>` — a removed transaction, keyboard dropped. */
export const removedText = (marker: '🗑' | '❌', view: TransactionView): string =>
  `${marker} ${transactionLine(view)}`;

/** `🗑 Удалено · <line>` — reply confirming `/undo`. */
export const undoneText = (view: TransactionView, lang: Lang): string =>
  `🗑 ${DELETED[lang]} · ${transactionLine(view)}`;

/** `/month` · `/week` summary: per-currency total + a per-category breakdown, or a no-data notice. */
export function spendingReportMessage(
  period: 'month' | 'week',
  report: SpendingReport,
  lang: Lang,
): string {
  const title = period === 'month' ? MONTH_TITLE[lang] : WEEK_TITLE[lang];
  if (report.totals.length === 0) return `${title}\n${NO_DATA[lang]}`;

  const totals = report.totals.map((t) => `${formatAmount(t.total)} ${t.currency}`).join(' · ');
  const lines = report.rows
    .map(
      (r) => `${CATEGORY_EMOJI[r.code] ?? '🧾'} ${r.name}: ${formatAmount(r.total)} ${r.currency}`,
    )
    .join('\n');
  return `${title}\n💸 ${totals}\n\n${lines}`;
}
