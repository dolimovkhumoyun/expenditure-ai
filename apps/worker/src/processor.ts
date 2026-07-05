/**
 * Text-pipeline orchestrator (docs/llm-pipeline.md §1–3, §7–8). Lives outside `core/` because it
 * wires the provider + Telegram together (the composition root). Flow:
 *   pre-filter → classify (silence gate, Hard Rule #8) → extract (+1 retry) → create → confirm.
 * A job carrying `correctionTxId` skips classification and re-extracts the reply as a correction to
 * that existing transaction (Fix / PENDING-Edit, §7). Dependencies are injected so tests drive it
 * with a mock provider + fake Telegram (docs/testing.md).
 */
import {
  config,
  logger,
  ClassificationSchema,
  ExtractionSchema,
  ReceiptGateSchema,
  estimateCostUsd,
  estimateVoiceCostUsd,
  estimateVisionCostUsd,
  voiceUnclearMessage,
  receiptUnreadableMessage,
  qaUnavailableMessage,
  type MessageJob,
  type Extraction,
  type TokenUsage,
} from '@budget/shared';
import {
  forChat,
  getChat,
  recordLlmUsage,
  Source,
  type UsageDelta,
  type LlmOperation,
  type LlmProvider,
} from '@budget/db';
import { prefilter } from './core/prefilter.js';
import {
  createTransaction,
  applyCorrection,
  recordUsage,
  resolveTxDate,
} from './core/transactions.js';
import { executeQaTool } from './core/reports.js';
import type { ChatTurn, ExtractInput, TextLlmProvider } from './llm/provider.js';
import type { VoiceLlmProvider } from './llm/whisper.js';
import type { VisionLlmProvider } from './llm/gemini.js';
import { qaMessages, QA_TOOLS } from './llm/prompts/qa.js';
import { confirmedReply, pendingReply, parseErrorMessage, toLang } from './replies.js';
import { withTyping } from './typing.js';

/** Minimal Telegram surface the processor needs — satisfied by grammY's `Api` and by a test fake. */
export interface TelegramSender {
  sendMessage(chatId: number, text: string, other?: { reply_markup?: unknown }): Promise<unknown>;
  /** Shows a transient status (e.g. "typing…") in the chat; auto-expires after ~5s (UX feedback). */
  sendChatAction(chatId: number, action: string): Promise<unknown>;
}

export interface ProcessorDeps {
  provider: TextLlmProvider;
  telegram: TelegramSender;
  /** Speech-to-text provider — only VOICE jobs need it (injected as a fake in tests). */
  voiceProvider?: VoiceLlmProvider;
  /** Downloads a Telegram voice `file_id` to a Buffer — only VOICE jobs need it. */
  downloadVoice?: (fileId: string) => Promise<Buffer>;
  /** Vision provider (Gemini) for receipt photos — only RECEIPT jobs need it. */
  visionProvider?: VisionLlmProvider;
  /** Downloads a Telegram photo `file_id` to a Buffer — only RECEIPT jobs need it. */
  downloadPhoto?: (fileId: string) => Promise<Buffer>;
  /** Injectable clock for deterministic "now" in tests. */
  now?: () => Date;
}

/** Parse model JSON leniently — strip stray prose/code fences before validating. */
function parseJson(content: string): unknown {
  const trimmed = content
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (!match) return undefined;
    try {
      return JSON.parse(match[0]);
    } catch {
      return undefined;
    }
  }
}

function usageDelta(usage: TokenUsage, extra: Partial<UsageDelta> = {}): UsageDelta {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: estimateCostUsd(usage),
    ...extra,
  };
}

/** Token counts consumed between two accumulator snapshots (isolates one call from a shared total). */
function deltaUsage(before: TokenUsage, after: TokenUsage): TokenUsage {
  return {
    inputTokens: after.inputTokens - before.inputTokens,
    outputTokens: after.outputTokens - before.outputTokens,
  };
}

/**
 * Fire-and-forget per-operation LLM cost row (dashboard spend-by-provider + usage breakdown). This is
 * pure telemetry that runs alongside the aggregate `recordUsage` choke point — it must never break the
 * pipeline, so failures are logged and swallowed.
 */
function logLlm(
  chatId: bigint,
  operation: LlmOperation,
  provider: LlmProvider,
  usage: TokenUsage,
  costUsd: number,
): void {
  void recordLlmUsage(chatId, {
    operation,
    provider,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd,
  }).catch((err) => logger.warn({ err: (err as Error).message }, 'llm usage telemetry failed'));
}

/** Current datetime formatted in the chat's timezone (e.g. "2026-07-05 14:30"). */
function localNow(now: Date, timezone: string): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return fmt.format(now).replace(',', '');
}

/** Extract with a single retry that appends the first attempt's validation error (§3). Mutates `usage`. */
async function extractWithRetry(
  provider: TextLlmProvider,
  baseInput: Omit<ExtractInput, 'retryError'>,
  usage: TokenUsage,
): Promise<Extraction | null> {
  let extraction: Extraction | null = null;
  let retryError: string | undefined;
  for (let attempt = 0; attempt < 2 && !extraction; attempt++) {
    const res = await provider.extract({ ...baseInput, retryError });
    usage.inputTokens += res.usage.inputTokens;
    usage.outputTokens += res.usage.outputTokens;
    const parsed = ExtractionSchema.safeParse(parseJson(res.content));
    if (parsed.success) extraction = parsed.data;
    else
      retryError = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
  }
  return extraction;
}

/** Loaded chat + the extractor context shared by the normal and correction paths. */
async function buildExtractContext(
  job: MessageJob,
  text: string,
  now: Date,
): Promise<{
  chatId: bigint;
  lang: ReturnType<typeof toLang>;
  baseInput: Omit<ExtractInput, 'retryError'>;
} | null> {
  const chatId = BigInt(job.chatId);
  const chat = await getChat(chatId);
  if (!chat) {
    logger.warn({ chatId: job.chatId }, 'no chat row for message; dropping');
    return null;
  }
  const categories = await forChat(chatId).categories.listActive();
  return {
    chatId,
    lang: toLang(chat.language),
    baseInput: {
      text,
      senderName: job.userName,
      nowLocal: localNow(now, chat.timezone),
      timezone: chat.timezone,
      categoryCodes: categories.map((c) => c.code),
      memberNames: job.userName ? [job.userName] : [],
      defaultCurrency: chat.defaultCurrency,
      language: chat.language,
    },
  };
}

export async function handleMessage(job: MessageJob, deps: ProcessorDeps): Promise<void> {
  // Q&A: answer a spending question via the read-only tool-calling loop (§6) — never stores a row.
  if (job.source === 'QA') return handleQa(job, deps);
  // Voice: download → transcribe, then the transcript joins the shared pipeline (§5).
  if (job.source === 'VOICE') return handleVoice(job, deps);
  // Receipt: download the photo → Gemini vision → shared persist/confirm tail (§4).
  if (job.source === 'RECEIPT') return handleReceipt(job, deps);
  if (job.source !== 'TEXT') return;

  // A correction reply (Fix / PENDING-Edit) re-extracts and updates an existing row (§7).
  if (job.correctionTxId != null) return handleCorrection(job, deps);

  await runPipeline(job, job.text, Source.TEXT, deps);
}

/**
 * The shared classify → extract → persist → confirm path (docs/llm-pipeline.md §2–3, §7–8), driven by
 * both TEXT (raw message) and VOICE (Whisper transcript). `source` is stamped on the stored row and
 * `text` becomes its `rawText`. The classify silence gate (Hard Rule #8) applies to both.
 */
async function runPipeline(
  job: MessageJob,
  text: string | undefined,
  source: Source,
  deps: ProcessorDeps,
): Promise<void> {
  const pf = prefilter(text);
  if (pf.skip) {
    logger.info({ chatId: job.chatId, messageId: job.messageId, reason: pf.reason }, 'prefiltered');
    return;
  }
  const body = text as string;

  const now = deps.now?.() ?? new Date();
  const ctx = await buildExtractContext(job, body, now);
  if (!ctx) return;
  const { chatId, lang, baseInput } = ctx;
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };

  // 1. Classify — the silence gate.
  const classifyRes = await deps.provider.classify({ text: body, senderName: job.userName });
  usage.inputTokens += classifyRes.usage.inputTokens;
  usage.outputTokens += classifyRes.usage.outputTokens;
  logLlm(chatId, 'classify', 'deepseek', classifyRes.usage, estimateCostUsd(classifyRes.usage));

  const classification = ClassificationSchema.safeParse(parseJson(classifyRes.content));
  if (!classification.success || !classification.data.is_transaction) {
    await recordUsage(chatId, usageDelta(usage));
    logger.info({ chatId: job.chatId, messageId: job.messageId }, 'not a transaction — silent');
    return; // Hard Rule #8: no reply, no reaction.
  }

  // Past the silence gate a reply is coming — show "typing…" for the extract + confirm tail (Hard Rule #8:
  // non-transactions returned above, so ordinary chatter never sees the indicator).
  await withTyping(deps.telegram, Number(job.chatId), async () => {
    // 2. Extract — one retry appending the validation error (docs/llm-pipeline.md §3).
    const extractBefore = { ...usage };
    const extraction = await extractWithRetry(deps.provider, baseInput, usage);
    logLlm(chatId, 'extract', 'deepseek', deltaUsage(extractBefore, usage), estimateCostUsd(usage) - estimateCostUsd(extractBefore));
    if (!extraction) {
      await recordUsage(chatId, usageDelta(usage));
      await deps.telegram.sendMessage(Number(job.chatId), parseErrorMessage(lang));
      logger.info({ chatId: job.chatId, messageId: job.messageId }, 'extraction failed after retry');
      return;
    }

    // 3. Persist (idempotent) + confirm — shared with the receipt path.
    await persistAndConfirm(chatId, job, extraction, source, lang, usageDelta(usage), body, deps);
  });
}

/**
 * The persist → confirm tail shared by the text/voice pipeline and the receipt path (§7–8). Insert is
 * idempotent on `(chatId, rawMessageId)`; a duplicate is billed but silent. `baseDelta` carries the
 * per-source token/cost accounting (DeepSeek for text/voice, Gemini + `receipts` for photos); the new
 * row adds `transactions: 1` on top. Confidence below the threshold lands as PENDING (§3).
 */
async function persistAndConfirm(
  chatId: bigint,
  job: MessageJob,
  extraction: Extraction,
  source: Source,
  lang: ReturnType<typeof toLang>,
  baseDelta: UsageDelta,
  rawText: string | undefined,
  deps: ProcessorDeps,
): Promise<void> {
  const result = await createTransaction({
    chatId,
    userId: BigInt(job.userId),
    firstName: job.userName,
    messageId: BigInt(job.messageId),
    rawText,
    source,
    extraction,
  });

  if (result.status === 'duplicate') {
    await recordUsage(chatId, baseDelta);
    logger.info({ chatId: job.chatId, messageId: job.messageId }, 'duplicate message — skipped');
    return;
  }

  await recordUsage(chatId, { ...baseDelta, transactions: 1 });

  const view = {
    txId: result.transaction.id,
    amount: extraction.amount,
    currency: extraction.currency,
    categoryCode: result.categoryCode,
    payer: job.userName ?? '',
    date: result.transaction.txDate,
  };
  const reply =
    extraction.confidence < config.CONFIDENCE_THRESHOLD
      ? pendingReply(view, lang)
      : confirmedReply(view, lang);

  await deps.telegram.sendMessage(Number(job.chatId), reply.text, { reply_markup: reply.keyboard });
  logger.info(
    {
      chatId: job.chatId,
      messageId: job.messageId,
      txId: view.txId,
      status: result.transaction.status,
    },
    'transaction stored',
  );
}

/**
 * Voice path (docs/llm-pipeline.md §5): download the OGG, transcribe via Whisper (auto language),
 * then hand the transcript to {@link runPipeline} with `source = VOICE`. The 2-minute cap was enforced
 * server-side before enqueue; the check here is a defensive backstop. `voiceMinutes` + the Whisper
 * cost are recorded on every attempt (§8) since the cost is incurred regardless of the transcript.
 * Only a *failed/empty* transcription gets a reply (silence/music); a valid non-transaction utterance
 * still stays silent via the classify gate.
 */
async function handleVoice(job: MessageJob, deps: ProcessorDeps): Promise<void> {
  const { voiceProvider, downloadVoice } = deps;
  if (!voiceProvider || !downloadVoice) {
    logger.error({ chatId: job.chatId, messageId: job.messageId }, 'voice deps missing — dropping');
    return;
  }
  if (!job.fileId) {
    logger.warn({ chatId: job.chatId, messageId: job.messageId }, 'voice job without fileId');
    return;
  }
  const duration = job.voiceDuration ?? 0;
  if (duration > config.VOICE_MAX_SECONDS) {
    logger.warn(
      { chatId: job.chatId, messageId: job.messageId, duration },
      'voice over cap — dropped',
    );
    return;
  }

  const chatId = BigInt(job.chatId);
  const chat = await getChat(chatId);
  if (!chat) {
    logger.warn({ chatId: job.chatId }, 'no chat row for voice message; dropping');
    return;
  }
  const lang = toLang(chat.language);

  let transcript = '';
  try {
    // A voice note is a deliberate action — show "typing…" during the slow download + Whisper step.
    transcript = await withTyping(deps.telegram, Number(job.chatId), async () => {
      const audio = await downloadVoice(job.fileId as string);
      const result = await voiceProvider.transcribe(audio);
      return result.text.trim();
    });
  } catch (err) {
    logger.error(
      { chatId: job.chatId, messageId: job.messageId, err: (err as Error).message },
      'voice transcription failed',
    );
  } finally {
    // Whisper is billed per audio minute regardless of the result (§8).
    const voiceCost = estimateVoiceCostUsd(duration);
    await recordUsage(chatId, { voiceMinutes: duration / 60, costUsd: voiceCost });
    logLlm(chatId, 'transcribe', 'whisper', { inputTokens: 0, outputTokens: 0 }, voiceCost);
  }

  if (!transcript) {
    await deps.telegram.sendMessage(Number(job.chatId), voiceUnclearMessage(lang));
    logger.info({ chatId: job.chatId, messageId: job.messageId }, 'voice unclear — asked to retry');
    return;
  }

  // Transcript flows through the same classify → extract → store path as text.
  await runPipeline(job, transcript, Source.VOICE, deps);
}

/**
 * Receipt path (docs/llm-pipeline.md §4): download the largest photo, run Gemini vision once (no
 * retry — re-sending the image doubles the cost), and let the model self-gate via `is_receipt`. A
 * photo skips the text classifier. Gemini + the `receipts` counter are billed on every attempt (§8)
 * regardless of outcome. Outcomes: not a receipt → silent (Hard Rule #8); a receipt whose total can't
 * be read (or a vision error) → "unreadable" reply; otherwise the shared persist/confirm tail. The
 * caption rides along as a hint only; a photo has no raw text, so `rawText` is null.
 */
async function handleReceipt(job: MessageJob, deps: ProcessorDeps): Promise<void> {
  const { visionProvider, downloadPhoto } = deps;
  if (!visionProvider || !downloadPhoto) {
    logger.error(
      { chatId: job.chatId, messageId: job.messageId },
      'receipt deps missing — dropping',
    );
    return;
  }
  if (!job.fileId) {
    logger.warn({ chatId: job.chatId, messageId: job.messageId }, 'receipt job without fileId');
    return;
  }

  const chatId = BigInt(job.chatId);
  const chat = await getChat(chatId);
  if (!chat) {
    logger.warn({ chatId: job.chatId }, 'no chat row for receipt message; dropping');
    return;
  }
  const lang = toLang(chat.language);
  const categories = await forChat(chatId).categories.listActive();
  const now = deps.now?.() ?? new Date();

  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let content = '';
  let visionFailed = false;
  try {
    // A receipt photo is a deliberate action — show "typing…" during the slow download + Gemini step.
    const res = await withTyping(deps.telegram, Number(job.chatId), async () => {
      const image = await downloadPhoto(job.fileId as string);
      return visionProvider.extractReceipt({
        image,
        mimeType: 'image/jpeg',
        caption: job.text,
        nowLocal: localNow(now, chat.timezone),
        timezone: chat.timezone,
        categoryCodes: categories.map((c) => c.code),
        defaultCurrency: chat.defaultCurrency,
        language: chat.language,
      });
    });
    content = res.content;
    usage.inputTokens += res.usage.inputTokens;
    usage.outputTokens += res.usage.outputTokens;
  } catch (err) {
    visionFailed = true;
    logger.error(
      { chatId: job.chatId, messageId: job.messageId, err: (err as Error).message },
      'receipt vision failed',
    );
  }

  // Gemini is billed per call and the photo counts against the `receipts` quota, whatever the result.
  const visionCost = estimateVisionCostUsd(usage);
  const baseDelta: UsageDelta = {
    receipts: 1,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: visionCost,
  };
  logLlm(chatId, 'vision', 'gemini', usage, visionCost);

  if (visionFailed) {
    await recordUsage(chatId, baseDelta);
    await deps.telegram.sendMessage(Number(job.chatId), receiptUnreadableMessage(lang));
    return;
  }

  const parsed = parseJson(content);

  // Self-gate: a non-receipt photo stays silent, exactly like the text classifier (Hard Rule #8).
  const gate = ReceiptGateSchema.safeParse(parsed);
  if (!gate.success || !gate.data.is_receipt) {
    await recordUsage(chatId, baseDelta);
    logger.info({ chatId: job.chatId, messageId: job.messageId }, 'not a receipt — silent');
    return;
  }

  // A receipt we couldn't extract a valid total from → ask for a clearer photo.
  const extraction = ExtractionSchema.safeParse(parsed);
  if (!extraction.success) {
    await recordUsage(chatId, baseDelta);
    await deps.telegram.sendMessage(Number(job.chatId), receiptUnreadableMessage(lang));
    logger.info({ chatId: job.chatId, messageId: job.messageId }, 'receipt total unreadable');
    return;
  }

  // A photo has no raw text — the caption is only a hint, so `rawText` is left null in the DB.
  await persistAndConfirm(
    chatId,
    job,
    extraction.data,
    Source.RECEIPT,
    lang,
    baseDelta,
    undefined,
    deps,
  );
}

/**
 * Re-extract a correction reply and overwrite the target transaction (docs/llm-pipeline.md §7). No
 * classify step (the user explicitly asked to fix) and no `transactions` counter bump — it's an edit,
 * not a new entry. Permission + tenant scope were checked server-side before enqueue; the scoped
 * update here is the last-line guard (a foreign/gone id updates nothing → silent).
 */
async function handleCorrection(job: MessageJob, deps: ProcessorDeps): Promise<void> {
  const text = job.text?.trim();
  const txId = job.correctionTxId;
  if (!text || txId == null) return;

  const now = deps.now?.() ?? new Date();
  const ctx = await buildExtractContext(job, text, now);
  if (!ctx) return;
  const { chatId, lang, baseInput } = ctx;
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };

  // An explicit Fix always warrants feedback — show "typing…" through the re-extract and update.
  await withTyping(deps.telegram, Number(job.chatId), async () => {
    const extraction = await extractWithRetry(deps.provider, baseInput, usage);
    logLlm(chatId, 'extract', 'deepseek', usage, estimateCostUsd(usage));
    if (!extraction) {
      await recordUsage(chatId, usageDelta(usage));
      await deps.telegram.sendMessage(Number(job.chatId), parseErrorMessage(lang));
      logger.info({ chatId: job.chatId, txId }, 'correction extraction failed after retry');
      return;
    }

    const result = await applyCorrection({ chatId, txId, extraction });
    await recordUsage(chatId, usageDelta(usage));
    if (result.status === 'not_found') {
      logger.info({ chatId: job.chatId, txId }, 'correction target not found — skipped');
      return;
    }

    const reply = confirmedReply(
      {
        txId,
        amount: extraction.amount,
        currency: extraction.currency,
        categoryCode: result.categoryCode,
        payer: job.userName ?? '',
        date: resolveTxDate(extraction.date),
      },
      lang,
    );
    await deps.telegram.sendMessage(Number(job.chatId), reply.text, {
      reply_markup: reply.keyboard,
    });
    logger.info({ chatId: job.chatId, txId }, 'transaction corrected');
  });
}

/** Max Q&A LLM round-trips before giving up — a safety cap on the tool-calling loop. */
const QA_MAX_TURNS = 4;

/**
 * Q&A path (docs/llm-pipeline.md §6): a tool-calling loop over whitelisted, chat-scoped, read-only
 * report tools. The LLM never writes SQL and never sees another chat's data — `executeQaTool` injects
 * `chatId` and the tool `switch` is the whitelist (Hard Rule #3). The loop runs entirely in the worker
 * (Hard Rule #4); `qaRequests` + tokens/cost are billed once per question regardless of outcome. On a
 * provider error or an empty/looping answer, a polite fallback is sent.
 */
async function handleQa(job: MessageJob, deps: ProcessorDeps): Promise<void> {
  const question = job.text?.trim();
  if (!question) return;

  const chatId = BigInt(job.chatId);
  const chat = await getChat(chatId);
  if (!chat) {
    logger.warn({ chatId: job.chatId }, 'no chat row for question; dropping');
    return;
  }
  const lang = toLang(chat.language);
  const now = deps.now?.() ?? new Date();
  const categories = await forChat(chatId).categories.listActive();

  const messages: ChatTurn[] = qaMessages({
    question,
    senderName: job.userName,
    senderUserId: job.userId,
    nowLocal: localNow(now, chat.timezone),
    timezone: chat.timezone,
    categoryCodes: categories.map((c) => c.code),
    defaultCurrency: chat.defaultCurrency,
  });

  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let answer: string | null = null;
  try {
    // A question always gets a reply (answer or fallback) — show "typing…" for the whole loop.
    answer = await withTyping(deps.telegram, Number(job.chatId), async () => {
      for (let turn = 0; turn < QA_MAX_TURNS; turn++) {
        const res = await deps.provider.chatWithTools(messages, QA_TOOLS, 600);
        usage.inputTokens += res.usage.inputTokens;
        usage.outputTokens += res.usage.outputTokens;

        if (res.toolCalls.length === 0) return res.content;
        // Record the assistant's tool-call turn, then run each tool and feed its result back (§6).
        messages.push({ role: 'assistant', content: res.content, toolCalls: res.toolCalls });
        for (const call of res.toolCalls) {
          const result = await executeQaTool(chatId, call.name, call.arguments);
          messages.push({ role: 'tool', toolCallId: call.id, content: result });
        }
      }
      return null;
    });
  } catch (err) {
    logger.error(
      { chatId: job.chatId, messageId: job.messageId, err: (err as Error).message },
      'qa failed',
    );
  } finally {
    // One Q&A request billed per question, plus token cost — whatever the outcome (§8).
    const qaCost = estimateCostUsd(usage);
    await recordUsage(chatId, {
      qaRequests: 1,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: qaCost,
    });
    logLlm(chatId, 'qa', 'deepseek', usage, qaCost);
  }

  const text = answer?.trim() || qaUnavailableMessage(lang);
  await deps.telegram.sendMessage(Number(job.chatId), text);
  logger.info({ chatId: job.chatId, messageId: job.messageId }, 'qa answered');
}
