/**
 * Framework-free transaction rendering (docs/llm-pipeline.md §7) — no grammY, no DB. Shared so the
 * worker (confirmation / PENDING replies) and the server (Fix/Delete callbacks, PENDING confirm,
 * corrections) format a transaction line and label its buttons identically. Each app builds its own
 * grammY `InlineKeyboard` from the exported labels + {@link buildCallback}.
 */

export type Lang = 'uz' | 'ru' | 'en';

/** Narrow an arbitrary stored language string to a supported {@link Lang} (defaults to ru). */
export function toLang(value: string | undefined): Lang {
  return value === 'uz' || value === 'en' ? value : 'ru';
}

export const CATEGORY_EMOJI: Record<string, string> = {
  food: '🍖',
  transport: '🚕',
  utilities: '💡',
  health: '💊',
  education: '📚',
  household: '🏠',
  clothing: '👕',
  gifts: '🎁',
  debt: '💵',
  entertainment: '🎉',
  other: '🧾',
};

export const FIX_LABEL: Record<Lang, string> = {
  uz: '✏️ Tuzatish',
  ru: '✏️ Исправить',
  en: '✏️ Fix',
};
export const DELETE_LABEL: Record<Lang, string> = {
  uz: '🗑 O‘chirish',
  ru: '🗑 Удалить',
  en: '🗑 Delete',
};
export const CONFIRM_LABEL: Record<Lang, string> = { uz: '✅ Ha', ru: '✅ Да', en: '✅ Yes' };
export const EDIT_LABEL: Record<Lang, string> = {
  uz: '✏️ Tahrirlash',
  ru: '✏️ Изменить',
  en: '✏️ Edit',
};
export const DISCARD_LABEL: Record<Lang, string> = {
  uz: '❌ Bekor',
  ru: '❌ Отмена',
  en: '❌ Discard',
};

export const PENDING_QUESTION: Record<Lang, string> = {
  uz: 'Buni shunday yozib qo‘yaymi?',
  ru: 'Записать так?',
  en: 'Should I log this?',
};

export const PARSE_ERROR: Record<Lang, string> = {
  uz: 'Tushunmadim 🤔 Iltimos, boshqacha yozing (masalan: “taksi 25000”).',
  ru: 'Не разобрал 🤔 Попробуйте иначе (например: «такси 25000»).',
  en: 'Couldn’t parse that 🤔 Please rephrase (e.g. “taxi 25000”).',
};

/** Voice note over the length cap (docs/llm-pipeline.md §5) — rejected before any transcription. */
export const VOICE_TOO_LONG: Record<Lang, string> = {
  uz: 'Ovozli xabar juda uzun 🎤 Iltimos, 2 daqiqadan qisqa yuboring.',
  ru: 'Голосовое слишком длинное 🎤 Пожалуйста, отправьте короче 2 минут.',
  en: 'Voice note is too long 🎤 Please keep it under 2 minutes.',
};

/** Empty/failed transcription (silence, music, unclear audio, §5). */
export const VOICE_UNCLEAR: Record<Lang, string> = {
  uz: 'Ovozni tushunolmadim 🎤 Iltimos, qaytadan urinib ko‘ring.',
  ru: 'Не расслышал голос 🎤 Пожалуйста, попробуйте ещё раз.',
  en: 'Couldn’t make out the audio 🎤 Please try again.',
};

/**
 * A photo that reads as a receipt but whose total couldn't be extracted (blurry/garbage, §4). A
 * photo that isn't a receipt at all stays silent (Hard Rule #8) — this string is not used there.
 */
export const RECEIPT_UNREADABLE: Record<Lang, string> = {
  uz: 'Chekni o‘qiy olmadim 🧾 Iltimos, aniqroq surat yuboring.',
  ru: 'Не смог прочитать чек 🧾 Пожалуйста, пришлите фото почётче.',
  en: 'Couldn’t read the receipt 🧾 Please send a clearer photo.',
};

/**
 * Monthly plan quota reached (docs/tenancy.md §2). Sent at most once per day per chat, then silence —
 * the throttle lives in the rate-limit layer, not here.
 */
export const QUOTA_REACHED: Record<Lang, string> = {
  uz: 'Oylik chek yakunlandi 🚫 Ko‘proq foydalanish uchun /plan orqali yangilang.',
  ru: 'Лимит плана на этот месяц исчерпан 🚫 Обновитесь через /plan.',
  en: 'Monthly plan limit reached 🚫 Upgrade with /plan for more.',
};

/** Q&A can't be answered right now (global budget breaker or a failed tool loop, §6). */
export const QA_UNAVAILABLE: Record<Lang, string> = {
  uz: 'Hozir javob bera olmayman 🤔 Birozdan so‘ng qayta urinib ko‘ring.',
  ru: 'Сейчас не могу ответить 🤔 Попробуйте чуть позже.',
  en: 'Can’t answer that right now 🤔 Please try again shortly.',
};

export interface TransactionView {
  txId: number;
  amount: number;
  currency: string;
  categoryCode: string;
  /** Payer's display name; may be empty when unknown (omitted from the line). */
  payer: string;
  date: Date;
}

/** `120 000` — group thousands with a thin space, drop trailing `.00`. */
export function formatAmount(amount: number): string {
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(amount);
}

/** `03.07` — day.month; the date is already resolved to the chat's timezone upstream. */
export function formatDate(date: Date): string {
  const d = String(date.getUTCDate()).padStart(2, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${d}.${m}`;
}

/** `120 000 UZS · 🍖 food · Aziz · 03.07` — empty parts (e.g. unknown payer) are dropped. */
export function transactionLine(v: TransactionView): string {
  const emoji = CATEGORY_EMOJI[v.categoryCode] ?? '🧾';
  return [
    `${formatAmount(v.amount)} ${v.currency}`,
    `${emoji} ${v.categoryCode}`,
    v.payer,
    formatDate(v.date),
  ]
    .filter((p) => p.trim().length > 0)
    .join(' · ');
}

export function parseErrorMessage(lang: Lang): string {
  return PARSE_ERROR[lang];
}

export function voiceTooLongMessage(lang: Lang): string {
  return VOICE_TOO_LONG[lang];
}

export function voiceUnclearMessage(lang: Lang): string {
  return VOICE_UNCLEAR[lang];
}

export function receiptUnreadableMessage(lang: Lang): string {
  return RECEIPT_UNREADABLE[lang];
}

export function quotaReachedMessage(lang: Lang): string {
  return QUOTA_REACHED[lang];
}

export function qaUnavailableMessage(lang: Lang): string {
  return QA_UNAVAILABLE[lang];
}

/** Prompt shown when `/support` is sent with no message text. */
const SUPPORT_USAGE: Record<Lang, string> = {
  uz: 'Yordam uchun xabaringizni yozing: /support <xabar>',
  ru: 'Опишите проблему после команды: /support <сообщение>',
  en: 'Describe your issue after the command: /support <message>',
};

/** Confirmation shown after a support ticket is opened. */
const SUPPORT_RECEIVED: Record<Lang, string> = {
  uz: '✅ Murojaatingiz qabul qilindi. Tez orada javob beramiz.',
  ru: '✅ Ваше обращение принято. Мы скоро ответим.',
  en: '✅ Your message has been received. We’ll get back to you soon.',
};

export function supportUsageMessage(lang: Lang): string {
  return SUPPORT_USAGE[lang];
}

export function supportReceivedMessage(lang: Lang): string {
  return SUPPORT_RECEIVED[lang];
}
