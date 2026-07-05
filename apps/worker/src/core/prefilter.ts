/**
 * Zero-cost pre-filters (docs/llm-pipeline.md §1) — run before any LLM call. Pure business logic,
 * no I/O. Skips messages that cannot be a transaction: too short, or carrying no amount signal at
 * all. The digit heuristic errs toward keeping messages (spelled numbers like "сто тысяч" survive),
 * so it never costs a missed transaction (docs/testing.md §1 false-negative guard).
 */
import { hasAmountSignal } from '@budget/shared';

const MIN_LENGTH = 4;

export interface PrefilterResult {
  skip: boolean;
  reason?: 'empty' | 'too-short' | 'no-amount-signal';
}

export function prefilter(text: string | undefined): PrefilterResult {
  if (!text) return { skip: true, reason: 'empty' };
  const trimmed = text.trim();
  if (trimmed.length < MIN_LENGTH) return { skip: true, reason: 'too-short' };
  if (!hasAmountSignal(trimmed)) return { skip: true, reason: 'no-amount-signal' };
  return { skip: false };
}
