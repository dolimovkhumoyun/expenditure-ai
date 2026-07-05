/**
 * Transaction correction/deletion business logic (docs/llm-pipeline.md §7, docs/phases.md Phase 3).
 * No Telegram/HTTP imports (module boundary) — the bot layer maps outcomes to replies. Tenant models
 * are touched only through the scoped repositories from `@budget/db`, so a txId from another chat
 * resolves to nothing (the forged-callback guard, docs/testing.md §3).
 */
import { forChat, TxStatus, MemberRole, Prisma, type Transaction } from '@budget/db';
import { getMemberRole } from './chats.js';

/** A transaction row with its category loaded (as returned by `transactions.findById`). */
export type TransactionWithCategory = Prisma.TransactionGetPayload<{ include: { category: true } }>;

/** Result of an action: `ok` carries the affected row for rendering; the others are refusals. */
export type ActionOutcome =
  | { status: 'ok'; transaction: TransactionWithCategory }
  | { status: 'not_found' }
  | { status: 'forbidden' };

/** Only the original payer or a chat admin/owner may fix/delete a transaction (§7). */
export function canModify(
  tx: Pick<Transaction, 'userId'>,
  userId: bigint,
  role: MemberRole | null,
): boolean {
  return tx.userId === userId || role === MemberRole.OWNER || role === MemberRole.ADMIN;
}

/**
 * Load a transaction and check the caller may act on it. Shared by delete/confirm/discard/fix so the
 * permission + scope decision lives in exactly one place.
 */
async function authorize(
  chatId: bigint,
  userId: bigint,
  txId: number,
): Promise<
  | { ok: true; tx: TransactionWithCategory }
  | { ok: false; outcome: { status: 'not_found' } | { status: 'forbidden' } }
> {
  const tx = await forChat(chatId).transactions.findById(txId);
  if (!tx) return { ok: false, outcome: { status: 'not_found' } };
  const role = await getMemberRole(chatId, userId);
  if (!canModify(tx, userId, role)) return { ok: false, outcome: { status: 'forbidden' } };
  return { ok: true, tx };
}

async function transition(
  chatId: bigint,
  userId: bigint,
  txId: number,
  status: TxStatus,
): Promise<ActionOutcome> {
  const auth = await authorize(chatId, userId, txId);
  if (!auth.ok) return auth.outcome;
  await forChat(chatId).transactions.setStatus(txId, status);
  return { status: 'ok', transaction: auth.tx };
}

/** Soft-delete a CONFIRMED transaction (Delete button). */
export function deleteTransaction(
  chatId: bigint,
  userId: bigint,
  txId: number,
): Promise<ActionOutcome> {
  return transition(chatId, userId, txId, TxStatus.DELETED);
}

/** Confirm a PENDING transaction (PENDING "Yes" button). */
export function confirmPending(
  chatId: bigint,
  userId: bigint,
  txId: number,
): Promise<ActionOutcome> {
  return transition(chatId, userId, txId, TxStatus.CONFIRMED);
}

/** Discard a PENDING transaction (PENDING "Discard" button). */
export function discardPending(
  chatId: bigint,
  userId: bigint,
  txId: number,
): Promise<ActionOutcome> {
  return transition(chatId, userId, txId, TxStatus.DELETED);
}

/**
 * Authorize a Fix / PENDING-Edit tap: caller must be allowed to modify the row. Returns the row so
 * the bot can build the correction prompt; mutation happens later when the worker re-extracts.
 */
export async function authorizeFix(
  chatId: bigint,
  userId: bigint,
  txId: number,
): Promise<ActionOutcome> {
  const auth = await authorize(chatId, userId, txId);
  return auth.ok ? { status: 'ok', transaction: auth.tx } : auth.outcome;
}

/** Soft-delete the caller's most recent transaction (`/undo`). Returns the removed row, or null. */
export async function undoLast(
  chatId: bigint,
  userId: bigint,
): Promise<TransactionWithCategory | null> {
  const repos = forChat(chatId);
  const last = await repos.transactions.findLastByUser(userId);
  if (!last) return null;
  await repos.transactions.setStatus(last.id, TxStatus.DELETED);
  // Reload with the category for rendering (findLastByUser returns the bare row).
  return repos.transactions.findById(last.id);
}
