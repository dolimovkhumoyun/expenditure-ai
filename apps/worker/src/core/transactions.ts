/**
 * Transaction persistence + usage accounting (docs/llm-pipeline.md §3, §8). Business logic: maps a
 * validated {@link Extraction} onto a tenant-scoped `Transaction`, enforces idempotency on
 * `(chatId, rawMessageId)` (Hard Rule #7), and folds token/transaction counts into the monthly
 * `Usage` row. DB access via `forChat` only (Hard Rule #1); no Telegram/provider imports here.
 */
import {
  forChat,
  ensureUser,
  Prisma,
  TxStatus,
  Source,
  type Transaction,
  type UsageDelta,
} from '@budget/db';
import { config, addDailySpend, type Extraction } from '@budget/shared';

export interface CreateTransactionParams {
  chatId: bigint;
  userId: bigint;
  /** Payer's Telegram first name — used to register the `User` row on first activity (see below). */
  firstName?: string;
  /** Telegram message id — the `rawMessageId` idempotency key. */
  messageId: bigint;
  rawText?: string;
  source: Source;
  extraction: Extraction;
}

export type CreateTransactionResult =
  { status: 'created'; transaction: Transaction; categoryCode: string } | { status: 'duplicate' };

export interface ApplyCorrectionParams {
  chatId: bigint;
  /** Id of the existing (CONFIRMED or PENDING) transaction to overwrite. */
  txId: number;
  extraction: Extraction;
}

export type ApplyCorrectionResult =
  { status: 'updated'; categoryCode: string } | { status: 'not_found' };

/** Monthly usage bucket key ("2026-07") for a given instant. */
export function periodKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** Parse the model's ISO date; fall back to now if it's unparseable. */
export function resolveTxDate(iso: string): Date {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/**
 * Create the transaction. Category code is resolved against the chat's own categories (fallback
 * `other`). Confidence below the threshold saves as PENDING (docs/llm-pipeline.md §3). A repeated
 * `(chatId, rawMessageId)` returns `duplicate` instead of throwing — the same update delivered twice
 * yields exactly one row.
 */
export async function createTransaction(
  params: CreateTransactionParams,
): Promise<CreateTransactionResult> {
  const repos = forChat(params.chatId);
  const ex = params.extraction;

  const category =
    (await repos.categories.findByCode(ex.category)) ??
    (await repos.categories.findByCode('other'));
  if (!category) {
    throw new Error(`chat ${params.chatId} has no categories seeded — cannot store transaction`);
  }

  const status =
    ex.confidence < config.CONFIDENCE_THRESHOLD ? TxStatus.PENDING : TxStatus.CONFIRMED;

  // Register the payer before inserting — in a group any member can send the first message, and only
  // the bot-adder is registered at onboarding, so a new member's `Transaction.userId`/`ChatMember` FKs
  // would otherwise violate. `User` is global (not tenant-scoped); the membership is chat-scoped.
  await ensureUser({ id: params.userId, firstName: params.firstName || 'Unknown' });
  await repos.members.ensure(params.userId);

  try {
    const transaction = await repos.transactions.create({
      // Money as a fixed-precision string — never a float (Hard Rule #6).
      amount: ex.amount.toFixed(2),
      currency: ex.currency,
      type: ex.type,
      categoryId: category.id,
      userId: params.userId,
      merchant: ex.merchant ?? null,
      description: ex.description || null,
      txDate: resolveTxDate(ex.date),
      source: params.source,
      confidence: ex.confidence,
      rawMessageId: params.messageId,
      rawText: params.rawText ?? null,
      status,
    });
    return { status: 'created', transaction, categoryCode: category.code };
  } catch (err) {
    if (isUniqueViolation(err)) return { status: 'duplicate' };
    throw err;
  }
}

/**
 * Overwrite an existing transaction with a freshly re-extracted correction (Fix / PENDING-Edit,
 * docs/llm-pipeline.md §7) and confirm it. Scoped update: a txId that isn't this chat's row updates
 * nothing and returns `not_found` (defense against a forged correction reaching the worker).
 */
export async function applyCorrection(
  params: ApplyCorrectionParams,
): Promise<ApplyCorrectionResult> {
  const repos = forChat(params.chatId);
  const ex = params.extraction;

  const category =
    (await repos.categories.findByCode(ex.category)) ??
    (await repos.categories.findByCode('other'));
  if (!category) {
    throw new Error(`chat ${params.chatId} has no categories seeded — cannot correct transaction`);
  }

  const { count } = await repos.transactions.applyCorrection(params.txId, {
    amount: ex.amount.toFixed(2),
    currency: ex.currency,
    type: ex.type,
    categoryId: category.id,
    merchant: ex.merchant ?? null,
    description: ex.description || null,
    txDate: resolveTxDate(ex.date),
    confidence: ex.confidence,
    status: TxStatus.CONFIRMED,
  });

  return count > 0 ? { status: 'updated', categoryCode: category.code } : { status: 'not_found' };
}

/**
 * Fold a usage delta into the current month's row, and add its USD cost to today's global-budget
 * counter (docs/tenancy.md §3) — this is the single accounting choke point every LLM/Whisper/Gemini
 * cost flows through, so the daily-spend breaker stays accurate. Spend tracking is best-effort.
 */
export async function recordUsage(chatId: bigint, delta: UsageDelta): Promise<void> {
  await forChat(chatId).usage.record(periodKey(new Date()), delta);
  await addDailySpend(delta.costUsd ?? 0);
}
