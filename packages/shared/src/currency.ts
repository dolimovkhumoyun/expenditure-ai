/**
 * Deterministic amount/currency parsing (docs/llm-pipeline.md §3). This backs up the LLM: colloquial
 * amounts like `120 ming`, `50к`, `1.5 млн`, `$20`, `сто тысяч` must resolve to a number even when
 * the model wobbles, and the pre-filter uses {@link hasAmountSignal} to skip messages that carry no
 * amount at all (zero LLM cost). Pure — no I/O, safe to import anywhere.
 *
 * Money magnitudes here stay well within Number's safe-integer range; callers convert to a Decimal
 * string before persisting (Hard Rule #6 — never store float money).
 */

/** Supported currencies (mirrors the Prisma `Transaction.currency` domain). */
export const CURRENCIES = ['UZS', 'USD', 'EUR', 'PLN'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** Multiplier keywords → factor. Case-insensitive, matched as substrings. */
const MULTIPLIERS: ReadonlyArray<readonly [string, number]> = [
  ['млрд', 1_000_000_000],
  ['миллиард', 1_000_000_000],
  ['млн', 1_000_000],
  ['mln', 1_000_000],
  ['million', 1_000_000],
  ['миллион', 1_000_000],
  ['ming', 1_000],
  ['минг', 1_000],
  ['тысяч', 1_000],
  ['тыс', 1_000],
];

/** Spelled hundreds used when a message has no digits at all (`сто тысяч`, `yuz ming`). */
const SPELLED_HUNDREDS: Readonly<Record<string, number>> = {
  сто: 100,
  двести: 200,
  триста: 300,
  четыреста: 400,
  пятьсот: 500,
  шестьсот: 600,
  семьсот: 700,
  восемьсот: 800,
  девятьсот: 900,
  yuz: 100,
};

/**
 * Word-form number keywords (multipliers + spelled hundreds) used by the pre-filter digit heuristic.
 * Bare `k`/`к` are deliberately excluded — they only count as an amount signal when glued to a digit
 * (`50к`), which the digit test already covers — otherwise the letter `к` matches most Russian text.
 */
export const SPELLED_NUMBER_KEYWORDS: readonly string[] = [
  'ming',
  'минг',
  'тыс',
  'тысяч',
  'тысяча',
  'тысячи',
  'млн',
  'mln',
  'million',
  'миллион',
  'млрд',
  'миллиард',
  ...Object.keys(SPELLED_HUNDREDS),
];

/**
 * True if the text carries any amount signal: a digit, a `<digit>k/к` shorthand, or a spelled-number
 * keyword. The pre-filter skips classification only when this is false (docs/llm-pipeline.md §1).
 * Erring toward `true` is safe: it costs an LLM call, never a missed transaction.
 */
export function hasAmountSignal(text: string): boolean {
  if (/\d/.test(text)) return true;
  const lower = text.toLowerCase();
  return SPELLED_NUMBER_KEYWORDS.some((kw) => lower.includes(kw));
}

/** Detect an explicit currency marker; returns null so the caller can fall back to the chat default. */
export function detectCurrency(text: string): Currency | null {
  const lower = text.toLowerCase();
  if (/\$|\busd\b|dollar|доллар/.test(lower)) return 'USD';
  if (/€|\beur\b|euro|евро/.test(lower)) return 'EUR';
  if (/zł|\bpln\b|\bzl\b|złoty|zloty|злот/.test(lower)) return 'PLN';
  if (/\bso'?m\b|\bsum\b|\buzs\b|сум/.test(lower)) return 'UZS';
  return null;
}

/**
 * Best-effort amount extraction. Returns the magnitude and any explicit currency, or null if no
 * amount is present. Handles: `<digit> k|к`, `<digit> <multiplier>`, bare digits, and the
 * digit-less `<hundreds> <multiplier>` form (`сто тысяч`).
 */
export function parseAmount(text: string): { amount: number; currency: Currency | null } | null {
  const lower = text.toLowerCase();
  const currency = detectCurrency(lower);

  // 1. `<number> k|к` shorthand: 50к, 250k, 85 к
  const kMatch = lower.match(/(\d+(?:[.,]\d+)?)\s*[kк](?![a-zа-я])/i);
  if (kMatch?.[1]) return { amount: toNumber(kMatch[1]) * 1_000, currency };

  // 2. `<number> <multiplier-word>`: 120 ming, 1.5 млн, 250 тысяч
  for (const [word, factor] of MULTIPLIERS) {
    const m = lower.match(new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*${word}`, 'i'));
    if (m?.[1]) return { amount: toNumber(m[1]) * factor, currency };
  }

  // 3. Bare digit number: кофе 25000, $20
  const digits = lower.match(/\d+(?:[.,]\d{3})*(?:[.,]\d+)?/);
  if (digits?.[0]) return { amount: toNumber(digits[0]), currency };

  // 4. Digit-less spelled form: `сто тысяч`, `yuz ming`
  for (const [word, base] of Object.entries(SPELLED_HUNDREDS)) {
    if (!lower.includes(word)) continue;
    for (const [mword, factor] of MULTIPLIERS) {
      if (lower.includes(mword)) return { amount: base * factor, currency };
    }
    return { amount: base, currency };
  }

  return null;
}

/** Parse a localized number token to a Number. Treats thousands separators and `,`-decimals. */
function toNumber(token: string): number {
  const t = token.trim();
  // A comma with 1–2 trailing digits is a decimal; otherwise separators are thousands groupers.
  if (/,\d{1,2}$/.test(t)) return Number(t.replace(/\./g, '').replace(',', '.'));
  return Number(t.replace(/[.,](?=\d{3}\b)/g, ''));
}
