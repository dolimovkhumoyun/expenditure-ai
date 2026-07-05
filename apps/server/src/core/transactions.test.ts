import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * Correction/deletion action logic (docs/testing.md §3): permission matrix (payer / admin / stranger)
 * and the forged-callback guard — a txId that isn't the acting chat's row resolves to `not_found`.
 * `@budget/db` is mocked with an in-memory store so no Postgres is needed.
 */
const h = vi.hoisted(() => {
  interface Row {
    id: number;
    chatId: bigint;
    userId: bigint;
    status: string;
    category: { code: string };
  }
  const txs = new Map<string, Row>(); // `${chatId}:${id}`
  const members = new Map<string, string>(); // `${chatId}:${userId}` -> role
  const k = (chatId: bigint, id: number | bigint) => `${chatId}:${id}`;
  return { txs, members, k, reset: () => (h.txs.clear(), h.members.clear()) };
});

vi.mock('@budget/db', () => {
  const TxStatus = { PENDING: 'PENDING', CONFIRMED: 'CONFIRMED', DELETED: 'DELETED' };
  const MemberRole = { OWNER: 'OWNER', ADMIN: 'ADMIN', MEMBER: 'MEMBER' };
  return {
    TxStatus,
    MemberRole,
    Prisma: {},
    prisma: {},
    forChat: (chatId: bigint) => ({
      transactions: {
        findById: async (id: number) => h.txs.get(h.k(chatId, id)) ?? null,
        setStatus: async (id: number, status: string) => {
          const r = h.txs.get(h.k(chatId, id));
          if (!r) return { count: 0 };
          r.status = status;
          return { count: 1 };
        },
        findLastByUser: async (userId: bigint) => {
          const rows = [...h.txs.values()].filter(
            (t) => t.chatId === chatId && t.userId === userId && t.status !== 'DELETED',
          );
          return rows.sort((a, b) => b.id - a.id)[0] ?? null;
        },
      },
      members: {
        get: async (userId: bigint) => {
          const role = h.members.get(h.k(chatId, userId));
          return role ? { role } : null;
        },
      },
    }),
  };
});

const { deleteTransaction, confirmPending, discardPending, authorizeFix, undoLast, canModify } =
  await import('./transactions.js');

const A = 1n;
const B = 2n;
const PAYER = 10n;
const ADMIN = 11n;
const STRANGER = 12n;

function seedTx(chatId: bigint, id: number, userId: bigint, status = 'CONFIRMED'): void {
  h.txs.set(h.k(chatId, id), { id, chatId, userId, status, category: { code: 'food' } });
}

beforeEach(() => {
  h.reset();
  h.members.set(h.k(A, ADMIN), 'ADMIN');
});

describe('canModify', () => {
  it('allows the payer, an admin, and an owner; denies a stranger', () => {
    const tx = { userId: PAYER };
    expect(canModify(tx, PAYER, null)).toBe(true);
    expect(canModify(tx, STRANGER, 'ADMIN' as never)).toBe(true);
    expect(canModify(tx, STRANGER, 'OWNER' as never)).toBe(true);
    expect(canModify(tx, STRANGER, 'MEMBER' as never)).toBe(false);
    expect(canModify(tx, STRANGER, null)).toBe(false);
  });
});

describe('deleteTransaction', () => {
  it('lets the payer delete their own row', async () => {
    seedTx(A, 100, PAYER);
    const out = await deleteTransaction(A, PAYER, 100);
    expect(out.status).toBe('ok');
    expect(h.txs.get(h.k(A, 100))!.status).toBe('DELETED');
  });

  it('lets an admin delete someone else’s row', async () => {
    seedTx(A, 100, PAYER);
    const out = await deleteTransaction(A, ADMIN, 100);
    expect(out.status).toBe('ok');
  });

  it('forbids a non-payer, non-admin', async () => {
    seedTx(A, 100, PAYER);
    const out = await deleteTransaction(A, STRANGER, 100);
    expect(out.status).toBe('forbidden');
    expect(h.txs.get(h.k(A, 100))!.status).toBe('CONFIRMED');
  });

  it('returns not_found for an unknown id', async () => {
    const out = await deleteTransaction(A, PAYER, 999);
    expect(out.status).toBe('not_found');
  });

  it('rejects a forged cross-chat id (B’s row from chat A) as not_found', async () => {
    seedTx(B, 200, PAYER);
    const out = await deleteTransaction(A, PAYER, 200);
    expect(out.status).toBe('not_found');
    expect(h.txs.get(h.k(B, 200))!.status).toBe('CONFIRMED'); // B untouched
  });
});

describe('PENDING confirm/discard', () => {
  it('confirmPending flips a pending row to CONFIRMED', async () => {
    seedTx(A, 100, PAYER, 'PENDING');
    const out = await confirmPending(A, PAYER, 100);
    expect(out.status).toBe('ok');
    expect(h.txs.get(h.k(A, 100))!.status).toBe('CONFIRMED');
  });

  it('discardPending soft-deletes a pending row', async () => {
    seedTx(A, 100, PAYER, 'PENDING');
    const out = await discardPending(A, PAYER, 100);
    expect(out.status).toBe('ok');
    expect(h.txs.get(h.k(A, 100))!.status).toBe('DELETED');
  });

  it('discard forged pending id is not_found', async () => {
    const out = await discardPending(A, PAYER, 555);
    expect(out.status).toBe('not_found');
  });
});

describe('authorizeFix', () => {
  it('returns the row for the payer', async () => {
    seedTx(A, 100, PAYER);
    const out = await authorizeFix(A, PAYER, 100);
    expect(out.status).toBe('ok');
  });

  it('forbids a stranger and never mutates', async () => {
    seedTx(A, 100, PAYER);
    const out = await authorizeFix(A, STRANGER, 100);
    expect(out.status).toBe('forbidden');
    expect(h.txs.get(h.k(A, 100))!.status).toBe('CONFIRMED');
  });
});

describe('undoLast', () => {
  it('soft-deletes the caller’s most recent row and returns it', async () => {
    seedTx(A, 100, PAYER);
    seedTx(A, 101, PAYER);
    const removed = await undoLast(A, PAYER);
    expect(removed?.id).toBe(101);
    expect(h.txs.get(h.k(A, 101))!.status).toBe('DELETED');
    expect(h.txs.get(h.k(A, 100))!.status).toBe('CONFIRMED');
  });

  it('returns null when the caller has nothing to undo', async () => {
    seedTx(A, 100, ADMIN); // someone else's row
    expect(await undoLast(A, PAYER)).toBeNull();
  });
});
