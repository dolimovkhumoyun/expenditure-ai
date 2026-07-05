/**
 * `pnpm eval:receipts` — runs the local receipt corpus against LIVE Gemini 2.5 Flash and reports the
 * total+date+merchant pass rate (docs/phases.md Phase 5 gate ≥ 80%, i.e. 8/10). Gated behind
 * GEMINI_API_KEY: with no key (or an empty/absent manifest) it prints a skip notice and exits 0, so CI
 * and contributors without real receipts are unaffected. Real images live only on disk (gitignored).
 *
 * Independent of the app config gate — imports only the shared schema, the production receipt prompt
 * templates, and the manifest, and calls the Gemini HTTP API directly (mirrors scripts/eval.ts).
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ExtractionSchema } from '../packages/shared/src/llm.js';
import { DEFAULT_CATEGORIES } from '../packages/shared/src/categories.js';
import { receiptSystemPrompt, receiptHint } from '../apps/worker/src/llm/prompts/receipt.js';
import type { ReceiptExtractInput } from '../apps/worker/src/llm/gemini.js';
import { receiptFixtures, type ReceiptFixture } from '../tests/fixtures/receipts/manifest.js';

const KEY = process.env.GEMINI_API_KEY;
if (!KEY) {
  console.log('[eval:receipts] GEMINI_API_KEY not set — skipping live eval (set it to run the corpus).');
  process.exit(0);
}
if (receiptFixtures.length === 0) {
  console.log(
    '[eval:receipts] no receipts in tests/fixtures/receipts/manifest.ts — drop real photos + labels to run.',
  );
  process.exit(0);
}

const BASE_URL = process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta';
const MODEL = process.env.GEMINI_MODEL ?? 'gemini-2.5-flash';
const CATEGORY_CODES = DEFAULT_CATEGORIES.map((c) => c.code);
const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures', 'receipts');

function mimeOf(file: string): string {
  if (/\.png$/i.test(file)) return 'image/png';
  if (/\.webp$/i.test(file)) return 'image/webp';
  return 'image/jpeg';
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    const m = content.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : undefined;
  }
}

async function callGemini(input: ReceiptExtractInput): Promise<string> {
  const hint = receiptHint(input);
  const parts: Array<Record<string, unknown>> = [];
  if (hint) parts.push({ text: hint });
  parts.push({ inlineData: { mimeType: input.mimeType, data: input.image.toString('base64') } });

  const res = await fetch(`${BASE_URL}/models/${MODEL}:generateContent?key=${KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: receiptSystemPrompt(input) }] },
      contents: [{ role: 'user', parts }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 500 },
    }),
  });
  if (!res.ok) throw new Error(`Gemini ${res.status} ${res.statusText}`);
  const body = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
}

const norm = (s: string): string => s.toLowerCase().trim();
const merchantMatches = (got: string | null, want: string): boolean => {
  if (!got) return false;
  const a = norm(got);
  const b = norm(want);
  return a.includes(b) || b.includes(a);
};

async function evaluate(fx: ReceiptFixture): Promise<{ ok: boolean; detail: string }> {
  const path = join(FIXTURE_DIR, fx.file);
  if (!existsSync(path)) return { ok: false, detail: 'file missing on disk' };

  const raw = await callGemini({
    image: readFileSync(path),
    mimeType: mimeOf(fx.file),
    nowLocal: new Date().toISOString().slice(0, 16).replace('T', ' '),
    timezone: 'Asia/Tashkent',
    categoryCodes: CATEGORY_CODES,
    defaultCurrency: fx.expect.currency ?? 'UZS',
    language: 'ru',
  });

  const parsed = ExtractionSchema.safeParse(parseJson(raw));
  if (!parsed.success) return { ok: false, detail: 'schema validation failed' };
  const e = parsed.data;

  const totalOk = e.amount === fx.expect.total;
  const dateOk = e.date === fx.expect.date;
  const merchantOk = merchantMatches(e.merchant, fx.expect.merchant);
  return {
    ok: totalOk && dateOk && merchantOk,
    detail: `total ${totalOk ? '✓' : `✗(${e.amount})`} · date ${dateOk ? '✓' : `✗(${e.date})`} · merchant ${merchantOk ? '✓' : `✗(${e.merchant ?? 'null'})`}`,
  };
}

async function main(): Promise<void> {
  let pass = 0;
  for (const fx of receiptFixtures) {
    let ok = false;
    let detail = '';
    try {
      ({ ok, detail } = await evaluate(fx));
    } catch (err) {
      detail = (err as Error).message;
    }
    if (ok) pass++;
    console.log(`${ok ? '✅' : '❌'} ${fx.file} — ${detail}`);
  }

  const total = receiptFixtures.length;
  const rate = pass / total;
  console.log(`\nOverall: ${pass}/${total} (${(rate * 100).toFixed(0)}%) — gate ≥ 80% (8/10)`);
  if (total < 10) console.log(`Note: only ${total} receipts labeled — add ≥ 10 for a representative gate.`);
  process.exit(rate >= 0.8 ? 0 : 1);
}

void main();
