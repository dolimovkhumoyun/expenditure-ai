/**
 * Inline-button callback-data contract for transaction actions. The worker *renders* these buttons
 * on confirmation / PENDING replies (Phase 2); the server *parses* them to route Fix/Delete and the
 * PENDING confirm/edit/discard flow (Phase 3). Shared so both sides agree on the wire format.
 *
 * Payload is the transaction id only. The acting chat is taken from `ctx.chat.id` at handle time —
 * a button lives in exactly one chat, so a callback can never target another tenant's row
 * (docs/tenancy.md; testing.md §3 forged-callback tests).
 */

/** `fix`/`del` act on a CONFIRMED tx; `pconf`/`pedit`/`pdisc` resolve a PENDING one. */
export const TX_ACTIONS = ['fix', 'del', 'pconf', 'pedit', 'pdisc'] as const;
export type TxAction = (typeof TX_ACTIONS)[number];

/** Matches any transaction-action callback: `<action>:<txId>`. */
export const TX_CALLBACK_PATTERN = /^(fix|del|pconf|pedit|pdisc):(\d+)$/;

/** Build callback data for a button. */
export function buildCallback(action: TxAction, txId: number): string {
  return `${action}:${txId}`;
}

/** Parse callback data back into `{ action, txId }`, or null if it isn't a tx-action callback. */
export function parseCallback(data: string): { action: TxAction; txId: number } | null {
  const m = TX_CALLBACK_PATTERN.exec(data);
  if (!m) return null;
  return { action: m[1] as TxAction, txId: Number(m[2]) };
}
