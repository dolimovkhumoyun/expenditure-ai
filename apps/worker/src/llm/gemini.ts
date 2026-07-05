/**
 * Gemini 2.5 Flash vision adapter (receipt OCR + extraction). No DB access (module boundary). The
 * photo is assumed to be a transaction, so this skips the text classifier — the model gates itself
 * via `is_receipt` (docs/llm-pipeline.md §4). One call per photo, no retry (re-sending the image
 * doubles the vision token cost). A missing key throws at call time so the worker still boots without
 * one. Verify the request/response shape against https://ai.google.dev/gemini-api/docs before trusting
 * this (CLAUDE.md: don't guess provider details).
 */
import { config } from '@budget/shared';
import type { LlmResult } from './provider.js';
import { receiptSystemPrompt, receiptHint } from './prompts/receipt.js';

/** Everything the receipt prompt + Gemini call need. `caption` is a hint only (Phase 5 decision). */
export interface ReceiptExtractInput {
  image: Buffer;
  /** Telegram photos are JPEG; passed through to Gemini as the inline part's mime type. */
  mimeType: string;
  caption?: string;
  /** Current datetime in the chat's timezone (resolves the receipt date fallback). */
  nowLocal: string;
  timezone: string;
  /** The chat's active category codes; the model must pick one of these. */
  categoryCodes: string[];
  defaultCurrency: string;
  language: string;
}

export interface VisionLlmProvider {
  extractReceipt(input: ReceiptExtractInput): Promise<LlmResult>;
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

async function extractReceipt(input: ReceiptExtractInput): Promise<LlmResult> {
  if (!config.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured — cannot process receipts');
  }

  const hint = receiptHint(input);
  const parts: Array<Record<string, unknown>> = [];
  if (hint) parts.push({ text: hint });
  parts.push({ inlineData: { mimeType: input.mimeType, data: input.image.toString('base64') } });

  const url = `${config.GEMINI_BASE_URL}/models/${config.GEMINI_MODEL}:generateContent?key=${config.GEMINI_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: receiptSystemPrompt(input) }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
        // Gemini 2.5 Flash is a thinking model and thinking tokens are charged against
        // maxOutputTokens. Left on, reasoning over a receipt photo can consume the whole budget and
        // leave *empty* content (finishReason MAX_TOKENS) — which the worker reads as "not a receipt"
        // and silently drops. This is deterministic structured extraction (temperature 0 + JSON
        // schema), so we disable thinking and give the JSON a comfortable budget.
        thinkingConfig: { thinkingBudget: 0 },
        maxOutputTokens: 800,
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Gemini request failed: ${res.status} ${res.statusText}`);
  }

  const body = (await res.json()) as GeminiResponse;
  const candidate = body.candidates?.[0];
  const content = candidate?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';

  // Empty content is a failure, not a "not a receipt" verdict — surface it so the caller replies
  // "unreadable" instead of silently dropping the photo. `MAX_TOKENS` means the output was truncated
  // (budget too low); other empty responses usually mean a safety block.
  if (!content) {
    throw new Error(`Gemini returned empty content (finishReason: ${candidate?.finishReason ?? 'unknown'})`);
  }

  return {
    content,
    usage: {
      inputTokens: body.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: body.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}

export function createVisionProvider(): VisionLlmProvider {
  return { extractReceipt };
}
