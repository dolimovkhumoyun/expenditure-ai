/**
 * `pnpm eval` — runs the fixture corpus against the LIVE DeepSeek model and reports per-language
 * pass rates (docs/testing.md §1; phase gate ≥ 90%). Gated behind DEEPSEEK_API_KEY: with no key it
 * prints a skip notice and exits 0, so CI and contributors without a key are unaffected.
 *
 * Deliberately independent of the app config gate — it imports only the shared schemas, the prompt
 * templates, and the fixtures, and calls the DeepSeek HTTP API directly.
 */
import { messageFixtures, type MessageFixture } from '../tests/fixtures/messages.js';
import { ClassificationSchema, ExtractionSchema } from '../packages/shared/src/llm.js';
import { DEFAULT_CATEGORIES } from '../packages/shared/src/categories.js';
import { classifyPrompt } from '../apps/worker/src/llm/prompts/classify.js';
import { extractPrompt } from '../apps/worker/src/llm/prompts/extract.js';

const KEY = process.env.DEEPSEEK_API_KEY;
if (!KEY) {
  console.log('[eval] DEEPSEEK_API_KEY not set — skipping live eval (set it to run the corpus).');
  process.exit(0);
}

const BASE_URL = process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com';
const MODEL = process.env.DEEPSEEK_MODEL ?? 'deepseek-chat';
const CATEGORY_CODES = DEFAULT_CATEGORIES.map((c) => c.code);

async function complete(
  messages: Array<{ role: string; content: string }>,
  maxTokens: number,
): Promise<string> {
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: MODEL,
      messages,
      temperature: 0,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
    }),
  });
  if (!res.ok) throw new Error(`DeepSeek ${res.status} ${res.statusText}`);
  const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return body.choices?.[0]?.message?.content ?? '';
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    const m = content.match(/\{[\s\S]*\}/);
    return m ? JSON.parse(m[0]) : undefined;
  }
}

async function evaluate(fx: MessageFixture): Promise<boolean> {
  const cls = ClassificationSchema.safeParse(
    parseJson(await complete(classifyPrompt({ text: fx.text }), 20)),
  );
  const isTx = cls.success && cls.data.is_transaction;

  if (fx.expect === null) return !isTx; // negative: must stay silent
  if (!isTx) return false;

  const raw = await complete(
    extractPrompt({
      text: fx.text,
      nowLocal: new Date().toISOString().slice(0, 16).replace('T', ' '),
      timezone: 'Asia/Tashkent',
      categoryCodes: CATEGORY_CODES,
      memberNames: [],
      defaultCurrency: 'UZS',
      language: fx.lang === 'mixed' ? 'ru' : fx.lang,
    }),
    400,
  );
  const parsed = ExtractionSchema.safeParse(parseJson(raw));
  if (!parsed.success) return false;
  const e = parsed.data;
  return (
    e.type === fx.expect.type && e.amount === fx.expect.amount && e.currency === fx.expect.currency
  );
}

async function main(): Promise<void> {
  const byLang = new Map<string, { pass: number; total: number }>();
  let pass = 0;

  for (const fx of messageFixtures) {
    let ok = false;
    try {
      ok = await evaluate(fx);
    } catch (err) {
      console.error(`[eval] error on "${fx.text}":`, (err as Error).message);
    }
    if (ok) pass++;
    const bucket = byLang.get(fx.lang) ?? { pass: 0, total: 0 };
    bucket.total++;
    if (ok) bucket.pass++;
    byLang.set(fx.lang, bucket);
    console.log(`${ok ? '✅' : '❌'} [${fx.lang}] ${fx.text}`);
  }

  console.log('\n── Pass rate by language ──');
  for (const [lang, { pass: p, total }] of byLang) {
    console.log(`  ${lang}: ${p}/${total} (${((p / total) * 100).toFixed(0)}%)`);
  }
  const rate = pass / messageFixtures.length;
  console.log(
    `\nOverall: ${pass}/${messageFixtures.length} (${(rate * 100).toFixed(1)}%) — gate ≥ 90%`,
  );
  process.exit(rate >= 0.9 ? 0 : 1);
}

void main();
