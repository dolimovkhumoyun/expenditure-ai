/**
 * Receipt-eval manifest (docs/phases.md Phase 5 gate: ≥ 8/10 real receipts extract total + date +
 * merchant). Real receipt photos are NOT committed (privacy + repo weight) — they are gitignored in
 * this directory. To run the live gate, drop ~10 real Uzbek/Russian receipt photos here and describe
 * each below, then run `GEMINI_API_KEY=… pnpm eval:receipts` (scripts/eval-receipts.ts).
 *
 * `date` is the receipt's own printed date (ISO YYYY-MM-DD). `merchant` is matched case-insensitively
 * as a substring either way, so a short distinctive token (e.g. "Korzinka") is enough.
 */
import type { Currency } from '@budget/shared';

export interface ReceiptFixture {
  /** Filename inside tests/fixtures/receipts/ (e.g. "korzinka-01.jpg"). */
  file: string;
  expect: {
    total: number;
    date: string;
    merchant: string;
    currency?: Currency;
  };
}

export const receiptFixtures: ReceiptFixture[] = [
  // { file: 'korzinka-01.jpg', expect: { total: 84000, date: '2026-07-04', merchant: 'Korzinka' } },
];
