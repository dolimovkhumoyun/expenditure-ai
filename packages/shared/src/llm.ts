/**
 * Zod contracts for LLM output (docs/llm-pipeline.md §2–3). Hard Rule #2: no LLM output reaches the
 * database without passing one of these schemas first. Shared so the worker, the fixtures, and the
 * `pnpm eval` runner all validate against the exact same shape.
 */
import { z } from 'zod';
import { CURRENCIES } from './currency.js';

/** Classifier output — the silence gate (Hard Rule #8). `max_tokens: 20`, temperature 0. */
export const ClassificationSchema = z.object({
  is_transaction: z.boolean(),
});
export type Classification = z.infer<typeof ClassificationSchema>;

/** Extractor output. `category` is validated against the chat's codes downstream, not here. */
export const ExtractionSchema = z.object({
  amount: z.number().positive(),
  currency: z.enum(CURRENCIES),
  type: z.enum(['EXPENSE', 'INCOME']),
  category: z.string().min(1),
  merchant: z.string().nullable(),
  date: z.string().min(1), // ISO date; resolved from the chat-local "now" by the prompt
  description: z.string(),
  confidence: z.number().min(0).max(1),
});
export type Extraction = z.infer<typeof ExtractionSchema>;

/**
 * Receipt-vision gate (docs/llm-pipeline.md §4). A photo skips the text classifier; instead the
 * vision model returns `is_receipt` alongside the extraction fields. `is_receipt: false` → stay
 * silent (Hard Rule #8); otherwise the *same* object is validated against {@link ExtractionSchema}.
 * `passthrough()` keeps the extraction keys so a single parse feeds both checks.
 */
export const ReceiptGateSchema = z.object({ is_receipt: z.boolean() }).passthrough();
export type ReceiptGate = z.infer<typeof ReceiptGateSchema>;

/** Token counts returned by the provider, folded into the monthly `Usage` row (§8). */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * DeepSeek pricing in USD per 1M tokens, used only for cost accounting/dashboards — never gates the
 * pipeline. VERIFY current figures against https://api-docs.deepseek.com before trusting the numbers
 * (CLAUDE.md: don't guess provider details); update this single constant if they change.
 */
export const DEEPSEEK_PRICING = {
  inputPerMillion: 0.27,
  outputPerMillion: 1.1,
} as const;

/** Estimated USD cost of one call from its token usage. */
export function estimateCostUsd(usage: TokenUsage): number {
  return (
    (usage.inputTokens / 1_000_000) * DEEPSEEK_PRICING.inputPerMillion +
    (usage.outputTokens / 1_000_000) * DEEPSEEK_PRICING.outputPerMillion
  );
}

/**
 * Whisper (whisper-1) pricing in USD per audio minute, used only for cost accounting (§8). VERIFY
 * against https://platform.openai.com/docs/pricing before trusting the figure (CLAUDE.md: don't guess
 * provider details); update this single constant if it changes.
 */
export const WHISPER_PRICE_PER_MINUTE = 0.006;

/** Estimated USD cost of transcribing `seconds` of audio via Whisper. */
export function estimateVoiceCostUsd(seconds: number): number {
  return (seconds / 60) * WHISPER_PRICE_PER_MINUTE;
}

/**
 * Gemini 2.5 Flash pricing in USD per 1M tokens, used only for cost accounting/dashboards — never
 * gates the pipeline (docs/llm-pipeline.md §8). The image is billed as input tokens by Gemini.
 * VERIFY current figures against https://ai.google.dev/gemini-api/docs/pricing before trusting the
 * numbers (CLAUDE.md: don't guess provider details); update this single constant if they change.
 */
export const GEMINI_PRICING = {
  inputPerMillion: 0.3,
  outputPerMillion: 2.5,
} as const;

/** Estimated USD cost of one Gemini vision call from its token usage. */
export function estimateVisionCostUsd(usage: TokenUsage): number {
  return (
    (usage.inputTokens / 1_000_000) * GEMINI_PRICING.inputPerMillion +
    (usage.outputTokens / 1_000_000) * GEMINI_PRICING.outputPerMillion
  );
}
